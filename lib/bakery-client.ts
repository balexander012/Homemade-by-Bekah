import type { SupabaseClient } from "@supabase/supabase-js";

export async function bakeryRequest<T>(
  client: SupabaseClient | null, workspace: string, endpoint: string, body?: object, signal?: AbortSignal,
): Promise<T> {
  const session = (await client?.auth.getSession())?.data.session;
  if (!session) throw new Error("Sign in again to open the bakery workspace.");
  const response = await fetch("/api/bakery/" + endpoint, {
    method: body ? "POST" : "GET", cache: "no-store", signal,
    headers: { Authorization: "Bearer " + session.access_token, "X-Bakery-Workspace": workspace,
      ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Bakery records are unavailable.");
  return result as T;
}
