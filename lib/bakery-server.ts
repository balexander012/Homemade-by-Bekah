import { bakeryFeatureEnabled } from "./deployment-config";
import { createClient } from "@supabase/supabase-js";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { authenticate, IntegrationError } from "./integration";
import { closedAvailability, type PublicAvailability } from "./bakery-orders";
import { supabaseUrl } from "./store";

export function bakeryWorkspace() {
  const parsed = z.uuid().safeParse(process.env.BAKERY_WORKSPACE_ID);
  if (!parsed.success) throw new IntegrationError("Bakery order service is not configured.", 503);
  return parsed.data;
}

export async function requireBakeryMember(request: Request) {
  const context = await authenticate(request, false);
  const workspace = bakeryWorkspace();
  if (request.headers.get("x-bakery-workspace") !== workspace || !context.workspaces.some(({ id }) => id === workspace))
    throw new IntegrationError("Open the bakery workspace to manage paid orders.", 403);
  return context.userId;
}

export function canManageCustomers(actor: string) {
  return bakeryFeatureEnabled("CUSTOMERS") &&
    (process.env.BAKERY_CUSTOMER_MANAGER_IDS ?? "").split(",").some((value) => value.trim() === actor);
}

export function packingEnabled() {
  return bakeryFeatureEnabled("ORDER_PACKING") && bakeryFeatureEnabled("INVENTORY");
}

export function canViewBakeryFinance(actor: string) {
  return bakeryFeatureEnabled("FINANCE_REPORT") &&
    (process.env.BAKERY_FINANCE_OWNER_IDS ?? "").split(",").some((id) => id.trim() === actor);
}

export function canViewMaterialCosts(actor: string) {
  return bakeryFeatureEnabled("INVENTORY_COSTING") && canViewBakeryFinance(actor);
}

export function serverClient() {
  const edge = Boolean(process.env.DENO_DEPLOYMENT_ID);
  const url = edge ? process.env.SUPABASE_URL : supabaseUrl;
  const secret = edge ? edgeDatabaseSecret() : process.env.BAKERY_SUPABASE_SERVER_KEY;
  if (!url || !secret) throw new IntegrationError("Bakery order service is not configured.", 503);
  return createClient(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(secret.startsWith("sb_secret_") ? { global: { fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.delete("authorization");
      return fetch(input, { ...init, headers });
    } } } : {}),
  });
}

function edgeDatabaseSecret() {
  const namedKeys = process.env.SUPABASE_SECRET_KEYS;
  if (namedKeys) {
    const secret = z.string().startsWith("sb_secret_").safeParse(JSON.parse(namedKeys)?.default);
    if (secret.success) return secret.data;
  }
  return process.env.SUPABASE_SERVICE_ROLE_KEY;
}

export async function bakeryRpc<T>(name: string, args: Record<string, unknown> = {}) {
  const { data, error } = await serverClient().rpc(name, { p_workspace: bakeryWorkspace(), ...args });
  if (error?.code === "42501") throw new IntegrationError("Workspace access is required.", 403);
  if (error?.code === "40001") throw new IntegrationError(error.message, 409);
  if (error?.code === "23505") throw new IntegrationError("This reference is already in use or another ordering window is open.", 409);
  if (error?.code === "23514") {
    const message = /^[\w .,?!’'-]{1,120}$/.test(error.message) ? error.message : "This change could not be saved.";
    throw new IntegrationError(message, 409);
  }
  if (error) {
    console.error("Bakery RPC failed", name, typeof error.code === "string" && /^([A-Z0-9]{5}|PGRST[0-9]{3})$/.test(error.code) ? error.code : "unknown");
    throw new IntegrationError("The bakery database is unavailable.", 503);
  }
  return data as T;
}

export function sameSecret(a: string, b: string) {
  const first = Buffer.from(a);
  const second = Buffer.from(b);
  return first.length === second.length && timingSafeEqual(first, second);
}

export function authorizeServer(request: Request, secret: string | undefined) {
  if (!secret) throw new IntegrationError("This bakery service is disabled.", 503);
  if (!sameSecret(request.headers.get("authorization") ?? "", "Bearer " + secret))
    throw new IntegrationError("Valid authorization is required.", 401);
}

export function storefrontOrigin() { return process.env.BAKERY_STOREFRONT_ORIGIN; }

export function publicHeaders() {
  const origin = storefrontOrigin();
  return { "Cache-Control": "no-store, max-age=0",
    ...(origin ? { "Access-Control-Allow-Origin": origin, "Vary": "Origin" } : {}) };
}

export const privateHeaders = { "Cache-Control": "private, no-store" };

export function bakeryFailure(error: unknown, headers = privateHeaders) {
  const status = error instanceof IntegrationError ? error.status : error instanceof SyntaxError || error instanceof z.ZodError ? 400 : 503;
  const message = error instanceof IntegrationError ? error.message
    : status === 400 ? "Check the form values and try again." : "The bakery service is temporarily unavailable.";
  return Response.json({ error: message }, { status, headers });
}

export async function boundedBody(request: Request, limit = 65536) {
  if (!request.body) throw new IntegrationError("A request body is required.", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new IntegrationError("The request is too large.", 413);
      }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString("utf8");
}

export async function liveAvailability() {
  if (!bakeryFeatureEnabled("ORDER_WINDOWS")) return closedAvailability;
  return bakeryRpc<PublicAvailability>("bakery_availability");
}

export function closedResponse() {
  return Response.json(closedAvailability, { status: 503, headers: publicHeaders() });
}
