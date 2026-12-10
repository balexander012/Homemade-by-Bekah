import { bakeryDeploymentEnv, bakeryFeatureEnabled } from "@/lib/deployment-config";
import { smsSendEnabled } from "@/lib/bakery-sms";
import { z } from "zod";
import { IntegrationError } from "@/lib/integration";
import { readLegacyStorefrontStatus } from "@/lib/ordering-display";
import { dashboardAction, type CatalogProductionProfile, type CheckoutCatalogItem, type Dashboard, type SandboxPickup, type ScheduledWindowEmail, type SquareSyncStatus } from "@/lib/bakery-orders";
import { bakeryFailure, bakeryRpc, boundedBody, liveAvailability, packingEnabled, privateHeaders, requireBakeryMember } from "@/lib/bakery-server";

import { drainSquareWork, reconcileSquare } from "@/lib/bakery-square";

import { squareWorkEnabled } from "@/lib/bakery-square-work";

function sandboxEnabled() {
  return bakeryDeploymentEnv() === "preview" && process.env.BAKERY_SHOW_SANDBOX_PICKUPS === "1" &&
    process.env.BAKERY_SQUARE_MODE === "sandbox";
}

function productionSyncEnabled() {
  return bakeryDeploymentEnv() === "production" && bakeryFeatureEnabled("SQUARE_SYNC") &&
    process.env.BAKERY_SQUARE_MODE === "production";
}

export const maxDuration = 60;

function syncEnvironment() {
  if (!squareWorkEnabled()) return null;
  return productionSyncEnabled() ? "production" : sandboxEnabled() ? "sandbox" : null;
}

async function dashboard() {
  const environment = syncEnvironment();
  const packing = packingEnabled();
  const production = bakeryFeatureEnabled("PRODUCTION_BATCHES");
  const catalogProductionEnabled = bakeryFeatureEnabled("CATALOG_PRODUCTION");
  const scheduleEmail = bakeryFeatureEnabled("SCHEDULED_EMAILS") && bakeryFeatureEnabled("BROADCASTS");
  const [data, availability, sandboxPickups, squareSync, checkoutCatalog, catalogProduction, scheduledEmail, storefrontStatus] = await Promise.all([
    production ? bakeryRpc<Dashboard>("bakery_production_dashboard", { p_show_packing: packing })
      : bakeryRpc<Dashboard>(packing ? "bakery_packing_dashboard" : "bakery_snapshot"), liveAvailability(),
    sandboxEnabled() ? bakeryRpc<SandboxPickup[]>("bakery_sandbox_pickups") : null,
    environment ? bakeryRpc<SquareSyncStatus>("bakery_square_sync_status", { p_environment: environment }) : null,
    (catalogProductionEnabled || bakeryFeatureEnabled("STRUCTURED_CHECKOUT"))
      ? bakeryRpc<CheckoutCatalogItem[]>("bakery_checkout_catalog") : null,
    catalogProductionEnabled ? bakeryRpc<CatalogProductionProfile[]>("bakery_catalog_production_profiles") : null,
    scheduleEmail ? bakeryRpc<ScheduledWindowEmail[]>("bakery_scheduled_window_email") : null,
    bakeryDeploymentEnv() === "production" && !bakeryFeatureEnabled("ORDER_WINDOWS") ? readLegacyStorefrontStatus() : null,
  ]);
  return Response.json({ data, availability, sandboxPickups, squareSync, checkoutCatalog, catalogProduction, scheduledEmail, storefrontStatus, canScheduleSms: smsSendEnabled(),
    canRecordPacking: packing,
    canManageOrdering: bakeryFeatureEnabled("ORDER_WINDOWS"),
    canSendOrderEmail: bakeryFeatureEnabled("BROADCASTS"),
    canManageProductPhotos: bakeryFeatureEnabled("PRODUCT_PHOTOS"),
    canReuseMappings: bakeryFeatureEnabled("REUSABLE_RECIPE_MAPPINGS"),
    canSyncSquare: productionSyncEnabled() }, { headers: privateHeaders });
}

export async function GET(request: Request) {
  try {
    await requireBakeryMember(request);
    return await dashboard();
  } catch (error) { return bakeryFailure(error); }
}

export async function POST(request: Request) {
  try {
    const actor = await requireBakeryMember(request);
    const input = dashboardAction.parse(JSON.parse(await boundedBody(request)));
    if (input.action === "sync_sandbox_pickups") {
      if (!sandboxEnabled()) throw new IntegrationError("Sandbox pickup sync is available only on the staging preview.", 403);
      await reconcileSquare();
      return await dashboard();
    }
    if (input.action === "sync_square_pickups") {
      if (!productionSyncEnabled()) throw new IntegrationError("Live Square pickup sync is disabled.", 403);
      await reconcileSquare({ automatic: input.automatic });
      return await dashboard();
    }
    if (input.action === "retry_square_record") {
      const environment = syncEnvironment();
      if (!environment) throw new IntegrationError("Square reconciliation is disabled.", 403);
      const requeued = await bakeryRpc<boolean>("bakery_retry_square_work", {
        p_environment: environment, p_kind: input.kind, p_reference: input.reference,
      });
      if (!requeued) throw new IntegrationError("Refresh Square status before retrying this record.", 409);
      await drainSquareWork();
      return await dashboard();
    }
    if (input.action === "schedule_window_email") {
      if (!bakeryFeatureEnabled("SCHEDULED_EMAILS") || !bakeryFeatureEnabled("BROADCASTS"))
        throw new IntegrationError("Email scheduling is unavailable.", 503);
      if (!await bakeryRpc<boolean>("bakery_schedule_window_email", { p_actor: actor,
        p_window: input.windowId, p_kind: input.kind, p_when: input.at }))
        throw new IntegrationError("This announcement has already started.", 409);
      return await dashboard();
    }
    if (input.action === "schedule_window_sms") {
      if (!smsSendEnabled()) throw new IntegrationError("SMS scheduling is disabled.", 503);
      await bakeryRpc("bakery_schedule_window_sms", { p_actor: actor,
        p_window: input.windowId, p_kind: input.kind, p_when: input.at });
      return await dashboard();
    }
    if (input.action === "checkout_catalog") {
      if (!bakeryFeatureEnabled("STRUCTURED_CHECKOUT") && !bakeryFeatureEnabled("CATALOG_PRODUCTION"))
        throw new IntegrationError("Catalog changes are disabled.", 409);
      const { action, ...data } = input;
      await bakeryRpc("bakery_edit_checkout_variant", { p_actor: actor, p_data: data });
      return await dashboard();
    }
    if (input.action === "catalog_production_profile") {
      if (!bakeryFeatureEnabled("CATALOG_PRODUCTION")) throw new IntegrationError("Product production profiles are unavailable.", 409);
      const { action, ...data } = input;
      await bakeryRpc("bakery_save_catalog_production", { p_actor: actor, p_data: data });
      return await dashboard();
    }
    if (input.action === "map_pickup_line") {
      const reusable = input.reusable && bakeryFeatureEnabled("REUSABLE_RECIPE_MAPPINGS");
      if (input.reusable && !reusable) throw new IntegrationError("Reusable product mappings are unavailable.", 409);
      await bakeryRpc(reusable ? "bakery_map_pickup_line_reusable" : "bakery_map_pickup_line", { p_actor: actor, p_order: input.orderId, p_line: input.lineId, p_mapping: input.mapping });
      return await dashboard();
    }
    if (input.action === "set_packaging" || input.action === "record_packing") {
      if (!packingEnabled()) throw new IntegrationError("Order packing is unavailable.", 409);
      if (input.action === "set_packaging") {
        await bakeryRpc("bakery_set_line_packaging", { p_actor: actor, p_order: input.orderId,
          p_line: input.lineId, p_expected: input.expected, p_supplies: input.supplies });
      } else {
        await bakeryRpc("bakery_record_order_packing", { p_actor: actor, p_order: input.orderId,
          p_token: input.token, p_usage: input.usage });
      }
      return await dashboard();
    }
    const { action, ...data } = input;
    if ((action === "open" || action === "notify") && !bakeryFeatureEnabled("ORDER_WINDOWS"))
      throw new IntegrationError("Connect the storefront checkout before opening orders here.", 409);
    if (action === "notify" && !bakeryFeatureEnabled("BROADCASTS"))
      throw new IntegrationError("Customer email is not set up. You can open orders without email.", 409);
    if ("opensAt" in data && Date.parse(data.opensAt) >= Date.parse(data.closesAt)) throw new z.ZodError([]);
    await bakeryRpc("bakery_manage", { p_actor: actor, p_action: action, p_data: data });
    return await dashboard();
  } catch (error) { return bakeryFailure(error); }
}
