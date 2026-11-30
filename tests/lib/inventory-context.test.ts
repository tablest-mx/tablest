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

import { inventoryCtxFrom, requireInventoryCtx } from "@/lib/inventory/context";

const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ORG = u(1);
const OTHER_ORG = u(2);
const USER = u(5);
const BRANCH = u(10);
const BRANCH_2 = u(11);
const OTHER_ORG_BRANCH = u(12);

type Perms = Record<string, boolean | "error">;

function session(
  extra: {
    user?: MemDbOptions["user"];
    perms?: Perms;
    memberships?: Row[];
    branches?: Row[];
    failBranches?: boolean;
  } = {},
) {
  const perms: Perms = extra.perms ?? { "inventory.view": true, "inventory.manage": true };
  const db = memDb({
    user: extra.user === undefined ? { id: USER, email: "dueno@correo.com", app_metadata: {} } : extra.user,
    tables: {
      memberships: extra.memberships ?? [{ id: u(6), org_id: ORG, user_id: USER, role: "owner", active: true }],
      branches: extra.branches ?? [
        { id: BRANCH, org_id: ORG },
        { id: BRANCH_2, org_id: ORG },
        { id: OTHER_ORG_BRANCH, org_id: OTHER_ORG },
      ],
    },
    fail: extra.failBranches ? [{ table: "branches", op: "select", error: { code: "XX000", message: "secreto" } }] : [],
    rpc: {
      has_permission: (args) => {
        const v = perms[String(args.p_key)];
        return v === "error" ? { error: { code: "XX000", message: "secreto" } } : { data: v === true };
      },
    },
  });
  return db;
}

const device = (over: Partial<DeviceLink> = {}): DeviceLink => ({ orgId: ORG, branchId: BRANCH, deviceId: u(7), ...over });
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

describe("inventoryCtxFrom: cuenta y permiso", () => {
  it("sin sesión: unauthenticated", async () => {
    const db = session({ user: null });
    expect(await inventoryCtxFrom(as(db), null, { write: false })).toEqual({ ok: false, error: "unauthenticated" });
  });

  it("un negocio que no es suyo (o un id mal formado) no se resuelve: unauthenticated", async () => {
    const db = session();
    expect(await inventoryCtxFrom(as(db), null, { orgId: OTHER_ORG, write: false })).toEqual({ ok: false, error: "unauthenticated" });
    expect(await inventoryCtxFrom(as(db), null, { orgId: "x", write: false })).toEqual({ ok: false, error: "unauthenticated" });
  });

  it("cuenta de empleado con PIN: forbidden, sin siquiera preguntar el permiso", async () => {
    const db = session({
      user: { id: USER, email: "cajero@staff.invalid", app_metadata: { staff: true, org_id: ORG } },
    });
    expect(await inventoryCtxFrom(as(db), device(), { write: false })).toEqual({ ok: false, error: "forbidden" });
    expect(db.rpcCalls).toHaveLength(0);
  });

  it("leer pide inventory.view; escribir pide inventory.manage", async () => {
    const db = session();
    const r = await inventoryCtxFrom(as(db), null, { write: false });
    expect(r.ok).toBe(true);
    expect(db.rpcCalls[0]).toEqual({ name: "has_permission", args: { p_org: ORG, p_key: "inventory.view" } });
    const w = await inventoryCtxFrom(as(db), null, { write: true });
    expect(w.ok).toBe(true);
    expect(db.rpcCalls[1]).toEqual({ name: "has_permission", args: { p_org: ORG, p_key: "inventory.manage" } });
  });

  it("solo con inventory.view se puede leer pero no escribir", async () => {
    const db = session({ perms: { "inventory.view": true, "inventory.manage": false } });
    expect((await inventoryCtxFrom(as(db), null, { write: false })).ok).toBe(true);
    expect(await inventoryCtxFrom(as(db), null, { write: true })).toEqual({ ok: false, error: "forbidden" });
  });

  it("sin permiso: forbidden; si la base falla al preguntar: failed", async () => {
    expect(await inventoryCtxFrom(as(session({ perms: {} })), null, { write: false })).toEqual({ ok: false, error: "forbidden" });
    const r = await inventoryCtxFrom(as(session({ perms: { "inventory.view": "error" } })), null, { write: false });
    expect(r).toEqual({ ok: false, error: "failed" });
    expect(JSON.stringify(r)).not.toContain("secreto");
  });

  it("el cliente del contexto es el de la sesión (el RLS sigue activo) y el negocio sale de la sesión", async () => {
    const db = session();
    const r = await inventoryCtxFrom(as(db), null, { write: false });
    expect(r.ok && r.data.db).toBe(db);
    expect(r.ok && r.data.orgId).toBe(ORG);
  });
});

describe("inventoryCtxFrom: sucursal", () => {
  it("la sucursal elegida, si es del negocio (en minúsculas)", async () => {
    const db = session();
    const r = await inventoryCtxFrom(as(db), device(), { branchId: BRANCH_2.toUpperCase(), write: false });
    expect(r).toEqual({ ok: true, data: { db, orgId: ORG, branchId: BRANCH_2 } });
  });

  it("una sucursal que no es uuid es invalid; una de otro negocio, forbidden", async () => {
    const db = session();
    expect(await inventoryCtxFrom(as(db), null, { branchId: "x", write: false })).toEqual({ ok: false, error: "invalid" });
    expect(await inventoryCtxFrom(as(db), null, { branchId: 5 as never, write: false })).toEqual({ ok: false, error: "invalid" });
    expect(await inventoryCtxFrom(as(db), null, { branchId: OTHER_ORG_BRANCH, write: false })).toEqual({ ok: false, error: "forbidden" });
    expect(await inventoryCtxFrom(as(db), null, { branchId: u(99), write: false })).toEqual({ ok: false, error: "forbidden" });
  });

  it("sin elegir: la de la caja vinculada si es del negocio", async () => {
    const db = session();
    const r = await inventoryCtxFrom(as(db), device({ branchId: BRANCH_2.toUpperCase() }), { write: false });
    expect(r.ok && r.data.branchId).toBe(BRANCH_2);
  });

  it("una caja de otro negocio no cuenta: con una sola sucursal se usa esa", async () => {
    const db = session({ branches: [{ id: BRANCH, org_id: ORG }, { id: OTHER_ORG_BRANCH, org_id: OTHER_ORG }] });
    const r = await inventoryCtxFrom(as(db), device({ orgId: OTHER_ORG, branchId: OTHER_ORG_BRANCH }), { write: false });
    expect(r.ok && r.data.branchId).toBe(BRANCH);
  });

  it("sin caja y con varias sucursales: sin sucursal (estado vacío, no error)", async () => {
    const db = session();
    expect(await inventoryCtxFrom(as(db), null, { write: false })).toEqual({ ok: true, data: { db, orgId: ORG, branchId: null } });
  });

  it("sin caja y sin sucursales: sin sucursal, tampoco es error", async () => {
    const db = session({ branches: [{ id: OTHER_ORG_BRANCH, org_id: OTHER_ORG }] });
    const r = await inventoryCtxFrom(as(db), null, { write: true });
    expect(r.ok && r.data.branchId).toBeNull();
  });

  it("si no se puede leer la sucursal: failed, sin texto de la base", async () => {
    const db = session({ failBranches: true });
    const r = await inventoryCtxFrom(as(db), null, { branchId: BRANCH, write: false });
    expect(r).toEqual({ ok: false, error: "failed" });
    const r2 = await inventoryCtxFrom(as(db), null, { write: false });
    expect(r2).toEqual({ ok: false, error: "failed" });
    expect(JSON.stringify([r, r2])).not.toContain("secreto");
  });
});

describe("requireInventoryCtx", () => {
  it("usa la sesión y la caja vinculada de la petición", async () => {
    const db = session();
    h.session = db;
    h.device = device({ branchId: BRANCH_2 });
    const r = await requireInventoryCtx({ write: false });
    expect(r).toEqual({ ok: true, data: { db, orgId: ORG, branchId: BRANCH_2 } });
  });

  it("pasa el negocio y la sucursal elegidos", async () => {
    const db = session();
    h.session = db;
    const r = await requireInventoryCtx({ orgId: ORG, branchId: BRANCH, write: true });
    expect(r.ok && r.data.branchId).toBe(BRANCH);
    expect(db.rpcCalls[0].args.p_key).toBe("inventory.manage");
  });

  it("si algo lanza: failed, sin filtrar el mensaje", async () => {
    h.throwOnClient = true;
    const r = await requireInventoryCtx({ write: false });
    expect(r).toEqual({ ok: false, error: "failed" });
    expect(JSON.stringify(r)).not.toContain("secreto");
  });
});
