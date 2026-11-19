import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedMaryKekas, type SeedEnv } from "../../scripts/seed/marykekas";
import { DEMO_MARK, ordersForDay, planPayments, seedDemoSales } from "../../scripts/seed/demo-sales";
import { getSalesReport } from "@/lib/reports/service";
import { adminClient, cleanup } from "./helpers";
import { loadLocalEnv } from "./helpers/local-env";

/**
 * Ventas de demostración (scripts/seed/demo-sales.ts) contra la base local: generan una semana con
 * las funciones reales, no duplican al repetirse, y las cifras de los reportes cuadran con los cortes.
 */

const local = loadLocalEnv();
const email = `demo-owner-${randomUUID()}@test.local`;
const env: SeedEnv = {
  url: local.url,
  anonKey: local.anonKey,
  serviceRoleKey: local.serviceRoleKey,
  ownerEmail: email,
  ownerPassword: randomUUID(),
};
const quiet = { log: () => {} };
let orgId = "";
let userId = "";

beforeAll(async () => {
  const first = await seedMaryKekas({ env, fetchImage: async () => null, ...quiet });
  orgId = first.orgId;
  const u = await adminClient().auth.admin.listUsers({ perPage: 200 });
  userId = u.data.users.find((x) => x.email === email)!.id;
}, 120_000);

afterAll(async () => {
  if (orgId) await cleanup([orgId], [userId]);
}, 60_000);

describe("ventas de demostración", () => {
  it("el azar es determinista y las formas de pago suman el total", () => {
    const a = ordersForDay("2026-11-07", 2, () => 0.5);
    expect(a).toBe(ordersForDay("2026-11-07", 2, () => 0.5));
    for (const total of [3480, 9396, 15000, 700]) {
      const pays = planPayments(total, Math.random);
      expect(pays.reduce((s, p) => s + p.amount_cents, 0)).toBe(total);
    }
  });

  it("se niega a correr contra una base que no es local", async () => {
    await expect(seedDemoSales({ env: { ...env, url: "https://abc.supabase.co" }, ...quiet })).rejects.toThrow(/solo corre contra Supabase local/);
    await expect(seedDemoSales({ env, dbUrl: "postgresql://u:p@db.abc.supabase.co:5432/postgres", ...quiet })).rejects.toThrow(
      /solo corre contra Supabase local/,
    );
  });

  it("genera una semana, no duplica al repetirse y cuadra con los cortes", async () => {
    const today = new Date();
    const first = await seedDemoSales({ env, weeks: 1, today, ...quiet });
    expect(first.orgId).toBe(orgId);
    expect(first.daysCreated).toBe(7);
    expect(first.orders).toBeGreaterThan(30);

    const again = await seedDemoSales({ env, weeks: 1, today, ...quiet });
    expect(again.daysCreated).toBe(0);
    expect(again.daysSkipped).toBe(7);

    const admin = adminClient();
    const shifts = await admin.from("shifts").select("id").eq("org_id", orgId).like("note", `${DEMO_MARK}%`);
    expect(shifts.data).toHaveLength(7);

    const branch = (await admin.from("branches").select("id").eq("org_id", orgId).single<{ id: string }>()).data!.id;
    const owner = createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const signed = await owner.auth.signInWithPassword({ email, password: env.ownerPassword });
    expect(signed.error).toBeNull();
    const ctx = { db: owner, orgId, branchId: branch };
    const range = { from: new Date(Date.now() - 9 * 86_400_000), to: new Date(Date.now() + 86_400_000) };
    const summary = await getSalesReport(ctx, "summary", range);
    const cuts = await getSalesReport(ctx, "shifts", range);
    const methods = await getSalesReport(ctx, "methods", range);
    expect(summary.ok && cuts.ok && methods.ok).toBe(true);
    if (!summary.ok || !cuts.ok || !methods.ok) return;
    expect(summary.data.ordersCount).toBe(first.orders);
    expect(summary.data.salesCents).toBe(first.salesCents);
    expect(cuts.data).toHaveLength(7);
    // Conciliación: ventas por forma de pago = ventas de los cortes (menos reembolsos, igual en ambos).
    for (const m of methods.data) {
      const fromShifts = cuts.data.reduce((t, s) => t + s.methods[m.method].salesCents, 0);
      expect(m.salesCents).toBe(fromShifts);
    }
  }, 240_000);
});
