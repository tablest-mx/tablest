import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InvCtx, InvResult } from "@/lib/inventory/types";
import {
  accessNoticeKey,
  inventoryAccessFrom,
  scopeFrom,
  type InventoryAccess,
} from "@/lib/inventory/access-state";

const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ORG = u(1);
const ORG_B = u(2);
const BRANCH = u(10);

const h = vi.hoisted(() => ({
  loadShell: vi.fn(),
  loadActiveShell: vi.fn(),
  requireCtx: vi.fn(),
  client: vi.fn(),
}));
vi.mock("@/lib/nav/load-shell", () => ({ loadShell: h.loadShell, loadActiveShell: h.loadActiveShell }));
vi.mock("@/lib/inventory/context", () => ({ requireInventoryCtx: h.requireCtx }));
vi.mock("@/lib/supabase/server", () => ({ createServerClient: h.client }));

import { loadInventoryAccess, loadInventoryLayoutState } from "@/app/inventario/_lib/access";

const okRes = (branchId: string | null, rpc: (name: string, args: unknown) => unknown): InvResult<InvCtx> => ({
  ok: true,
  data: { db: { rpc } as never, orgId: ORG, branchId },
});
const group = (id: string) => ({ id, items: [] });
const shellOrg = (orgId: string, groups: string[]) => ({ orgId, nav: groups.map(group) });

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const fn of Object.values(h)) fn.mockReset();
});

describe("scopeFrom (negocio y sucursal de la dirección)", () => {
  it("toma el primer valor de org y de branch, o null", () => {
    expect(scopeFrom({ org: ORG, branch: BRANCH })).toEqual({ org: ORG, branch: BRANCH });
    expect(scopeFrom({ org: [ORG, ORG_B], branch: [BRANCH] })).toEqual({ org: ORG, branch: BRANCH });
    expect(scopeFrom({})).toEqual({ org: null, branch: null });
    expect(scopeFrom(undefined)).toEqual({ org: null, branch: null });
    expect(scopeFrom({ org: "", branch: [] })).toEqual({ org: null, branch: null });
  });
});

describe("inventoryAccessFrom (quién entra y con qué)", () => {
  const ctx = (branchId: string | null): InvCtx => ({ db: {} as never, orgId: ORG, branchId });

  it("con permiso y sucursal elegida, entra (y dice si además puede escribir)", () => {
    const read = inventoryAccessFrom({ ok: true, data: ctx(BRANCH) }, true);
    expect(read).toMatchObject({ state: "ok", canManage: true });
    const view = inventoryAccessFrom({ ok: true, data: ctx(BRANCH) }, false);
    expect(view).toMatchObject({ state: "ok", canManage: false });
  });

  it("con permiso pero sin sucursal elegible es un estado propio, no un error", () => {
    const res = inventoryAccessFrom({ ok: true, data: ctx(null) }, true);
    expect(res).toMatchObject({ state: "noBranch", canManage: true });
  });

  it("sin permiso (forbidden) o sin cuenta con correo: acceso denegado", () => {
    expect(inventoryAccessFrom({ ok: false, error: "forbidden" }, false)).toEqual({ state: "noAccess" });
  });

  it("los demás fallos son errores con su llave cerrada", () => {
    for (const error of ["unauthenticated", "invalid", "not_found", "conflict", "failed"] as const) {
      expect(inventoryAccessFrom({ ok: false, error }, false)).toEqual({ state: "error", error });
    }
  });

  it("jamás concede escritura si el permiso no se confirmó con un true estricto", () => {
    const res = inventoryAccessFrom({ ok: true, data: ctx(BRANCH) }, "yes" as unknown as boolean);
    expect(res).toMatchObject({ state: "ok", canManage: false });
  });
});

describe("accessNoticeKey (qué texto explica cada estado)", () => {
  it("cada estado sin acceso apunta a una llave del namespace inventario", () => {
    const noBranch: InventoryAccess = { state: "noBranch", ctx: { db: {} as never, orgId: ORG, branchId: null }, canManage: true };
    expect(accessNoticeKey({ state: "noAccess" })).toBe("noAccess");
    expect(accessNoticeKey(noBranch as Exclude<InventoryAccess, { state: "ok" }>)).toBe("noBranch");
    expect(accessNoticeKey({ state: "error", error: "failed" })).toBe("errors.failed");
    expect(accessNoticeKey({ state: "error", error: "unauthenticated" })).toBe("errors.unauthenticated");
  });
});

describe("loadInventoryAccess (lo que cada pantalla pide al abrir)", () => {
  const has = (manage: boolean) => vi.fn(async () => ({ data: manage, error: null }));

  it("resuelve el negocio con el shell, pide el contexto de LECTURA y averigua si puede escribir", async () => {
    const rpc = has(true);
    h.loadActiveShell.mockResolvedValue({ orgId: ORG });
    h.requireCtx.mockResolvedValue(okRes(BRANCH, rpc));
    const access = await loadInventoryAccess({ org: ORG_B, branch: BRANCH });
    expect(h.loadActiveShell).toHaveBeenCalledWith(ORG_B);
    expect(h.requireCtx).toHaveBeenCalledWith({ orgId: ORG, branchId: BRANCH, write: false });
    expect(rpc).toHaveBeenCalledWith("has_permission", { p_org: ORG, p_key: "inventory.manage" });
    expect(access).toMatchObject({ state: "ok", canManage: true });
  });

  it("quien solo tiene inventory.view entra, pero sin escritura", async () => {
    h.loadActiveShell.mockResolvedValue({ orgId: ORG });
    h.requireCtx.mockResolvedValue(okRes(BRANCH, has(false)));
    expect(await loadInventoryAccess({})).toMatchObject({ state: "ok", canManage: false });
  });

  it("si la consulta del permiso de escritura falla, queda en solo lectura", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: "boom" } }));
    h.loadActiveShell.mockResolvedValue({ orgId: ORG });
    h.requireCtx.mockResolvedValue(okRes(BRANCH, rpc));
    expect(await loadInventoryAccess({})).toMatchObject({ state: "ok", canManage: false });
    const throws = vi.fn(async () => {
      throw new Error("red");
    });
    h.requireCtx.mockResolvedValue(okRes(BRANCH, throws));
    expect(await loadInventoryAccess({})).toMatchObject({ state: "ok", canManage: false });
  });

  it("sin sucursal elegible devuelve noBranch con el contexto", async () => {
    h.loadActiveShell.mockResolvedValue({ orgId: ORG });
    h.requireCtx.mockResolvedValue(okRes(null, has(true)));
    expect(await loadInventoryAccess({})).toMatchObject({ state: "noBranch", canManage: true });
  });

  it("acceso denegado a quien no tiene permiso: ni siquiera pregunta por la escritura", async () => {
    h.loadActiveShell.mockResolvedValue({ orgId: ORG });
    h.requireCtx.mockResolvedValue({ ok: false, error: "forbidden" });
    expect(await loadInventoryAccess({})).toEqual({ state: "noAccess" });
  });

  it("sin negocio en el shell (menú mínimo) es acceso denegado y no llega a la base", async () => {
    h.loadActiveShell.mockResolvedValue({ orgId: null });
    expect(await loadInventoryAccess({})).toEqual({ state: "noAccess" });
    expect(h.requireCtx).not.toHaveBeenCalled();
  });

  it("una sucursal mal formada llega como error invalid (la valida el contexto)", async () => {
    h.loadActiveShell.mockResolvedValue({ orgId: ORG });
    h.requireCtx.mockResolvedValue({ ok: false, error: "invalid" });
    expect(await loadInventoryAccess({ branch: "x" })).toEqual({ state: "error", error: "invalid" });
  });

  it("una excepción inesperada no rompe la página: error failed", async () => {
    h.loadActiveShell.mockResolvedValue({ orgId: ORG });
    h.requireCtx.mockRejectedValue(new Error("boom"));
    expect(await loadInventoryAccess({})).toEqual({ state: "error", error: "failed" });
  });
});

describe("loadInventoryLayoutState (lo que el marco necesita para las pestañas)", () => {
  const supabase = (manageByOrg: Record<string, boolean>) => ({
    rpc: vi.fn(async (_name: string, args: { p_org: string }) => ({ data: manageByOrg[args.p_org] === true, error: null })),
  });
  const shell = (orgs: unknown[], hasEmailSession = true) => ({ orgs, defaultOrgId: ORG, hasEmailSession });

  it("dueño con inventory.manage: ve y puede administrar", async () => {
    h.loadShell.mockResolvedValue(shell([shellOrg(ORG, ["ventas", "inventario"])]));
    h.client.mockResolvedValue(supabase({ [ORG]: true }));
    expect(await loadInventoryLayoutState()).toEqual({ canView: true, canManage: true });
  });

  it("gerente con solo inventory.view: ve, sin administrar", async () => {
    h.loadShell.mockResolvedValue(shell([shellOrg(ORG, ["inventario"])]));
    h.client.mockResolvedValue(supabase({ [ORG]: false }));
    expect(await loadInventoryLayoutState()).toEqual({ canView: true, canManage: false });
  });

  it("sin el grupo Inventario en ningún negocio no hay acceso, ni se consulta la base", async () => {
    h.loadShell.mockResolvedValue(shell([shellOrg(ORG, ["ventas"])]));
    expect(await loadInventoryLayoutState()).toEqual({ canView: false, canManage: false });
    expect(h.client).not.toHaveBeenCalled();
  });

  it("una cuenta de empleado (sin correo) nunca ve Inventario", async () => {
    h.loadShell.mockResolvedValue(shell([shellOrg(ORG, ["inventario"])], false));
    expect(await loadInventoryLayoutState()).toEqual({ canView: false, canManage: false });
    expect(h.client).not.toHaveBeenCalled();
  });

  it("con varios negocios basta con poder administrar en uno; solo los que dan acceso se consultan", async () => {
    const db = supabase({ [ORG]: false, [ORG_B]: true });
    h.loadShell.mockResolvedValue(shell([shellOrg(ORG, ["inventario"]), shellOrg(ORG_B, ["inventario"]), shellOrg(u(3), ["ventas"])]));
    h.client.mockResolvedValue(db);
    expect(await loadInventoryLayoutState()).toEqual({ canView: true, canManage: true });
    expect(db.rpc).toHaveBeenCalledTimes(2);
  });

  it("si la consulta de escritura falla, ve pero en solo lectura (nunca rompe el marco)", async () => {
    h.loadShell.mockResolvedValue(shell([shellOrg(ORG, ["inventario"])]));
    h.client.mockRejectedValue(new Error("sin base"));
    expect(await loadInventoryLayoutState()).toEqual({ canView: true, canManage: false });
  });
});
