import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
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
    create table public.recipe_versions(id uuid primary key,workspace_id uuid references public.workspaces,document jsonb);
    create table public.recipe_approvals(workspace_id uuid references public.workspaces,version_id uuid references public.recipe_versions);
  `);
  const directory = new URL("../supabase/migrations/", import.meta.url);
  for (const migration of (await readdir(directory)).filter((name) => /^2026120700.*\.sql$/.test(name)).sort()) {
    await setup.query(await readFile(new URL(migration, directory), "utf8"));
  }
  const staff = randomUUID();
  await setup.query("insert into auth.users values ($1)", [staff]);
  for (const competingFor of ["variant", "pickup", "cross-channel variant", "cross-channel pickup"]) {
    const workspace = randomUUID();
    await setup.query("insert into public.workspaces values ($1)", [workspace]);
    await setup.query("insert into public.workspace_members values ($1,$2)", [workspace, staff]);
    const id = randomUUID();
    const variantOnly = competingFor.endsWith("variant");
    const crossChannel = competingFor.startsWith("cross-channel");
    const firstPickup = "2090-12-09T15:00:00Z";
    const secondPickup = "2090-12-09T16:00:00Z";
    await setup.query("insert into bakery.windows(id,workspace,label,opens_at,closes_at,state) values ($1,$2,$3,now()-interval '1 hour','2090-12-09','open')", [id, workspace, competingFor]);
    await setup.query("insert into bakery.variants(window_id,id,label,price,capacity) values ($1,'cookie','Cookies',2400,$2)", [id, variantOnly ? 1 : 2]);
    await setup.query("insert into bakery.slots(window_id,pickup_at,capacity) values ($1,$2,1),($1,$3,1)", [id, firstPickup, secondPickup]);
    const contenders = [new pg.Client({ connectionString: target.href }), new pg.Client({ connectionString: target.href })];
    try {
      await Promise.all(contenders.map((client) => client.connect()));
      let staffWindow = id;
      if (competingFor === "cross-channel pickup") {
        staffWindow = randomUUID();
        await setup.query("insert into bakery.windows(id,workspace,label,opens_at,closes_at,state) values ($1,$2,'Staff draft',now()-interval '1 hour','2090-12-09','draft')", [staffWindow, workspace]);
        await setup.query("insert into bakery.variants(window_id,id,label,price,capacity) values ($1,'cookie','Cookies',2400,2)", [staffWindow]);
        await setup.query("insert into bakery.slots(window_id,pickup_at,capacity) values ($1,$2,1)", [staffWindow, firstPickup]);
      }
      const guest = (client, pickup) => client.query(
        "select public.bakery_reserve($1,$2,$3,$4)", [workspace, randomUUID(), id, {
          buyer: "Test buyer", email: "buyer@example.test", pickup, items: { cookie: 1 },
        }],
      );
      const staffPickup = variantOnly ? secondPickup : firstPickup;
      const second = crossChannel
        ? contenders[1].query("select public.bakery_create_manual_order($1,$2,$3,$4)", [
          workspace, staff, randomUUID(), {
            channel: "phone", buyer: "Test staff order", placedAt: new Date(Date.now()-1000).toISOString(),
            pickup: staffPickup, windowId: staffWindow, confirmed: true, discountCents: 0, tipCents: 0,
            items: [{ label: "Cookies", variantId: "cookie", quantity: 1, unitCents: 2400 }],
          },
        ])
        : guest(contenders[1], staffPickup);
      const result = await Promise.allSettled([guest(contenders[0], firstPickup), second]);
      assert.equal(result.filter((entry) => entry.status === "fulfilled").length, 1);
      const denied = result.find((entry) => entry.status === "rejected");
      assert.match(denied.reason.message, variantOnly ? /sold out|lacks enough remaining capacity/i : /pickup time/i);
      const { rows: [row] } = await setup.query("select count(*)::int as bookings from bakery.orders where workspace=$1", [workspace]);
      assert.equal(row.bookings, 1);
      console.log(`Concurrent last ${competingFor}: one accepted, one rejected`);
    } finally {
      await Promise.all(contenders.map((client) => client.end()));
    }
  }
} finally { await setup.end(); }
