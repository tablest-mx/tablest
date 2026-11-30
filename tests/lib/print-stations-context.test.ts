import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { DeviceLink } from "@/lib/auth/device";
import { memDb, type MemDbOptions } from "./inventory-mem-db";

vi.mock("@/lib/supabase/server", () => ({ createServerClient: async () => null }));
vi.mock("@/lib/auth/session", () => ({ readDevice: async () => null }));

import { printCtxFrom } from "@/lib/print/stations-context";

const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ORG = u(1);
const USER = u(5);
const BRANCH = u(10);

function session(perms: Record<string, boolean | "error">, user: MemDbOptions["user"] = { id: USER, email: "a@b.com", app_metadata: {} }) {
  return memDb({
    user,
    tables: { memberships: [{ id: u(6), org_id: ORG, user_id: USER, role: "waiter", active: true }] },
    rpc: {
      has_permission: (a) => {
        const v = perms[String(a.p_key)];
        return v === "error" ? { error: { code: "XX000", message: "secreto" } } : { data: v === true };
      },
    },
  });
}
const device: DeviceLink = { orgId: ORG, branchId: BRANCH, deviceId: u(7) };
const as = (db: ReturnType<typeof session>) => db as unknown as SupabaseClient;

describe("printCtxFrom", () => {
  it("sin equipo vinculado es forbidden", async () => {
    expect(await printCtxFrom(as(session({ "order.manage": true })), null)).toEqual({ ok: false, error: "forbidden" });
  });
  it("sin sesión es unauthenticated", async () => {
    expect(await printCtxFrom(as(session({}, null)), device)).toEqual({ ok: false, error: "unauthenticated" });
  });
  it("negocio y sucursal salen del equipo; basta order.manage", async () => {
    const r = await printCtxFrom(as(session({ "payment.take": false, "order.manage": true })), device);
    expect(r).toMatchObject({ ok: true, data: { orgId: ORG, branchId: BRANCH } });
  });
  it("basta payment.take", async () => {
    expect((await printCtxFrom(as(session({ "payment.take": true })), device)).ok).toBe(true);
  });
  it("sin ninguno de los dos permisos es forbidden", async () => {
    expect(await printCtxFrom(as(session({ "payment.take": false, "order.manage": false })), device)).toEqual({ ok: false, error: "forbidden" });
  });
  it("falla de la base es failed", async () => {
    expect(await printCtxFrom(as(session({ "payment.take": "error" })), device)).toEqual({ ok: false, error: "failed" });
  });
});
