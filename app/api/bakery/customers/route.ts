import { z } from "zod";
import { bakeryFeatureEnabled } from "@/lib/deployment-config";
import { smsSendEnabled } from "@/lib/bakery-sms";
import { bakeryFailure, bakeryRpc, boundedBody, canManageCustomers, privateHeaders, requireBakeryMember } from "@/lib/bakery-server";
import { customerFilter, customerUpdate, type CustomerProfile, type CustomerRow, type CustomerSubscriberOverview } from "@/lib/bakery-customers";
import { IntegrationError } from "@/lib/integration";

async function authorize(request: Request) {
  const actor = await requireBakeryMember(request);
  if (!canManageCustomers(actor)) throw new IntegrationError("Authorized customer access is required.", 403);
  return actor;
}

export async function GET(request: Request) {
  try {
    await authorize(request);
    const query = new URL(request.url).searchParams;
    if (query.has("id") || query.has("order")) {
      const customer = await bakeryRpc<CustomerProfile | null>("bakery_customer_details", {
        p_id: z.uuid().nullable().parse(query.get("id")), p_order: z.uuid().nullable().parse(query.get("order")),
      });
      return Response.json({ customer }, { headers: privateHeaders });
    }
    const { query: search, page } = customerFilter.parse(Object.fromEntries(query));
    const [customers, counts] = await Promise.all([
      bakeryRpc<CustomerRow[]>("bakery_search_customers", { p_search: search, p_page: page }),
      bakeryFeatureEnabled("SUBSCRIBER_OVERVIEW") ? bakeryRpc<Pick<CustomerSubscriberOverview, "email" | "sms">>("bakery_subscriber_overview") : null,
    ]);
    const subscribers = counts ? { ...counts, emailSending: bakeryFeatureEnabled("BROADCASTS"), smsSending: smsSendEnabled() } : null;
    return Response.json({ customers: customers.slice(0, 25), more: customers.length > 25, subscribers }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}

export async function POST(request: Request) {
  try {
    const actor = await authorize(request);
    const data = customerUpdate.parse(JSON.parse(await boundedBody(request, 4096)));
    if (data.action === "link_order") {
      const id = await bakeryRpc<string>("bakery_review_customer_order", { p_actor: actor, p_order: data.order, p_customer: data.customer ?? null });
      return Response.json({ id }, { headers: privateHeaders });
    }
    const { action, id, revision, ...changes } = data;
    const saved = await bakeryRpc<boolean>("bakery_update_customer", {
      p_actor: actor, p_id: id, p_revision: revision, p_data: changes,
    });
    if (!saved) throw new IntegrationError("This customer changed. Reopen the profile before saving.", 409);
    return Response.json({ id }, { headers: privateHeaders });
  } catch (error) { return bakeryFailure(error); }
}
