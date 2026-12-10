import { bakeryFeatureEnabled } from "./deployment-config";
import { z } from "zod";
import { bakeryRpc } from "./bakery-server";
import { IntegrationError } from "./integration";

export type SquareEnvironment = "sandbox" | "production";
export type SquareWorkKind = "payment" | "order";
type Reason = "unlinked" | "provider_unavailable" | "invalid_provider_record" | "order_conflict";
type Result = "applied" | "ignored" | "stale" | "replayed" | "unlinked" | "order_conflict";
type Job = { kind: SquareWorkKind; reference: string; lease: string };

export const squareWorkEnabled = () => bakeryFeatureEnabled("SQUARE_WORK_QUEUE");

export function queueSquareWork(
  environment: SquareEnvironment, kind: SquareWorkKind, reference: string, event: string | null = null, recheck = false,
) {
  return bakeryRpc<string>("bakery_queue_square_work", {
    p_environment: environment, p_kind: kind, p_reference: reference, p_event: event, p_recheck: recheck,
  });
}

export async function runSquareWork(
  environment: SquareEnvironment, deadline: number, reconcile: (job: Job) => Promise<Result>,
) {
  let applied = 0;
  const perJobBudget = bakeryFeatureEnabled("SQUARE_FINANCE") ? 26_000 : 17_000;
  for (let count = 0; count < 24 && Date.now() + perJobBudget < deadline; count++) {
    const job = await bakeryRpc<Job | null>("bakery_claim_square_work", { p_environment: environment });
    if (!job) break;
    let outcome = "done";
    let reason: Reason | null = null;
    try {
      const result = await reconcile(job);
      if (result === "applied") applied++;
      if (result === "unlinked" || result === "order_conflict") {
        outcome = result === "unlinked" ? "retry" : "needs_review";
        reason = result;
      }
    } catch (error) {
      outcome = "retry";
      if (error instanceof z.ZodError) reason = "invalid_provider_record";
      else if (error instanceof IntegrationError && error.status === 409) {
        outcome = "needs_review";
        reason = "order_conflict";
      } else reason = "provider_unavailable";
    }
    await bakeryRpc("bakery_finish_square_work", {
      p_environment: environment, p_kind: job.kind, p_reference: job.reference,
      p_lease: job.lease, p_outcome: outcome, p_reason: reason,
    });
  }
  return applied;
}
