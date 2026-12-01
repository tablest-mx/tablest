import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { DeviceLink } from "@/lib/auth/device";
import { memDb, type MemDbOptions, type Row } from "./inventory-mem-db";

const h = vi.hoisted(() => ({ session: null as unknown, device: null as unknown, throwOnClient: false }));
vi.mock("@/lib/supabase/server", () => ({
  createServerClient: async () => {
    if (h.throwOnClient) throw new Error("secreto interno");
    return h.session;
  },
}));
vi.mock("@/lib/auth/session", () => ({ readDevice: async () => h.device }));

import { customersCtxFrom, requireCustomersCtx } from "@/lib/customers/admin-context";

const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ORG = u(1);
const OTHER_ORG = u(2);
const USER = u(5);

function session(extra: { user?: MemDbOptions["user"]; perm?: boolean | "error"; memberships?: Row[] } = {}) {
  return memDb({
    user: extra.user === undefined ? { id: USER, email: "dueno@correo.com", app_metadata: {} } : extra.user,
    tables: { memberships: extra.memberships ?? [{ id: u(6), org_id: ORG, user_id: USER, role: "owner", active: true }] },
    rpc: {
      has_permission: () => (extra.perm === "error" ? { error: { code: "XX000", message: "secreto" } } : { data: extra.perm ?? true }),
    },
  });
}
const device = (): DeviceLink => ({ orgId: ORG, branchId: u(10), deviceId: u(7) });
const as = (db: ReturnType<typeof session>) => db as unknown as SupabaseClient;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  h.session = null;
  h.device = null;
  h.throwOnClient = false;
});

describe("customersCtxFrom", () => {
  it("sin sesión: unauthenticated", async () => {
    expect(await customersCtxFrom(as(session({ user: null })), null)).toEqual({ ok: false, error: "unauthenticated" });
  });

  it("un negocio ajeno o mal formado no se resuelve: unauthenticated", async () => {
    const db = session();
    expect(await customersCtxFrom(as(db), null, OTHER_ORG)).toEqual({ ok: false, error: "unauthenticated" });
    expect(await customersCtxFrom(as(db), null, "x")).toEqual({ ok: false, error: "unauthenticated" });
  });

  it("cuenta de empleado con PIN: forbidden sin preguntar el permiso", async () => {
    const db = session({ user: { id: USER, email: "cajero@staff.invalid", app_metadata: { staff: true, org_id: ORG } } });
    expect(await customersCtxFrom(as(db), device())).toEqual({ ok: false, error: "forbidden" });
    expect(db.rpcCalls).toHaveLength(0);
  });

  it("sin customer.manage: forbidden", async () => {
    const db = session({ perm: false });
    expect(await customersCtxFrom(as(db), null)).toEqual({ ok: false, error: "forbidden" });
    expect(db.rpcCalls[0]).toEqual({ name: "has_permission", args: { p_org: ORG, p_key: "customer.manage" } });
  });

  it("error al preguntar el permiso: failed", async () => {
    expect(await customersCtxFrom(as(session({ perm: "error" })), null)).toEqual({ ok: false, error: "failed" });
  });

  it("dueño con permiso: contexto con la sesión y el negocio", async () => {
    const db = session();
    expect(await customersCtxFrom(as(db), null)).toEqual({ ok: true, data: { db, orgId: ORG } });
  });
});

describe("requireCustomersCtx", () => {
  it("usa la sesión real", async () => {
    const db = session();
    h.session = db;
    expect(await requireCustomersCtx()).toEqual({ ok: true, data: { db, orgId: ORG } });
  });

  it("un fallo inesperado devuelve failed sin filtrar el texto", async () => {
    h.throwOnClient = true;
    expect(await requireCustomersCtx()).toEqual({ ok: false, error: "failed" });
  });
});
