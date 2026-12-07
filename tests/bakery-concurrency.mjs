import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";

const target = new URL(process.env.BAKERY_TEST_DATABASE_URL ?? "postgresql://localhost/bakery_test");
assert.ok(["localhost", "127.0.0.1"].includes(target.hostname) && target.pathname === "/bakery_test",
  "Use a disposable local database named bakery_test.");
const setup = new pg.Client({ connectionString: target.href });
await setup.connect();
try {
  const { rows: [existing] } = await setup.query("select to_regclass('public.workspaces') as workspaces");
  assert.equal(existing.workspaces, null, "Create a fresh disposable local database.");
  await setup.query(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users(id uuid primary key);
    create table public.workspaces(id uuid primary key);
    create table public.workspace_members(workspace_id uuid references public.workspaces, user_id uuid references auth.users);
    create table public.recipe_versions(id uuid primary key,workspace_id uuid references public.workspaces);
  `);
  await setup.query(await readFile(new URL("../supabase/migrations/202612070001_bakery_orders.sql", import.meta.url), "utf8"));
  const workspace = randomUUID();
  await setup.query("insert into public.workspaces values ($1)", [workspace]);
  for (const competingFor of ["variant", "pickup"]) {
    const id = randomUUID();
    const firstPickup = "2090-12-09T15:00:00Z";
    const secondPickup = "2090-12-09T16:00:00Z";
    await setup.query("update bakery.windows set state='closed'");
    await setup.query("insert into bakery.windows(id,workspace,label,opens_at,closes_at,state) values ($1,$2,$3,now()-interval '1 hour','2090-12-09','open')", [id, workspace, competingFor]);
    await setup.query("insert into bakery.variants(window_id,id,label,price,capacity) values ($1,'cookie','Cookies',2400,$2)", [id, competingFor === "variant" ? 1 : 2]);
    await setup.query("insert into bakery.slots(window_id,pickup_at,capacity) values ($1,$2,1),($1,$3,1)", [id, firstPickup, secondPickup]);
    const contenders = [new pg.Client({ connectionString: target.href }), new pg.Client({ connectionString: target.href })];
    try {
      await Promise.all(contenders.map((client) => client.connect()));
      const result = await Promise.allSettled(contenders.map((client, index) => client.query(
        "select public.bakery_reserve($1,$2,$3,$4)",
        [workspace, randomUUID(), id, { buyer: "Test buyer", email: "buyer@example.test",
          pickup: competingFor === "variant" && index === 1 ? secondPickup : firstPickup, items: { cookie: 1 } }],
      )));
      assert.equal(result.filter((entry) => entry.status === "fulfilled").length, 1);
      const denied = result.find((entry) => entry.status === "rejected");
      assert.match(denied.reason.message, competingFor === "variant" ? /sold out/ : /Pickup time/);
      console.log(`Concurrent last ${competingFor}: one accepted, one rejected`);
    } finally {
      await Promise.all(contenders.map((client) => client.end()));
    }
  }
} finally { await setup.end(); }
