import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  require: vi.fn(),
  revalidate: vi.fn(),
  admin: { saveProgram: vi.fn(), updateCustomer: vi.fn(), reconcile: vi.fn() },
  caja: { adjustStamps: vi.fn() },
}));
vi.mock("@/lib/customers/admin-context", () => ({ requireCustomersCtx: h.require }));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidate }));
vi.mock("@/lib/customers/admin-service", () => h.admin);
vi.mock("@/lib/customers/service", () => h.caja);

import { adjustCustomerStampsAction, reconcileAction, saveProgramAction, updateCustomerAction } from "@/app/clientes/actions";
import { DEFAULT_PROGRAM } from "@/lib/customers/program";

const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ORG = u(1);
const CUST = u(30);
const REQ = u(60);
const ctx = { db: {} as never, orgId: ORG };
const INVALID = { ok: false, error: "invalid" };
const okRes = <T,>(data: T) => ({ ok: true as const, data });
const all = () => [...Object.values(h.admin), ...Object.values(h.caja)];

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.require.mockResolvedValue({ ok: true, data: ctx });
  for (const fn of all()) fn.mockResolvedValue(okRes(null));
});
afterEach(() => {
  vi.restoreAllMocks();
  h.require.mockReset();
  h.revalidate.mockReset();
  for (const fn of all()) fn.mockReset();
});

describe("acciones de administración de clientes: la forma se valida antes del contexto", () => {
  it("entradas mal formadas no llegan ni al contexto ni al servicio", async () => {
    expect(await saveProgramAction(undefined, null)).toEqual(INVALID);
    expect(await saveProgramAction(undefined, { ...DEFAULT_PROGRAM, stampsRequired: 0 })).toEqual(INVALID);
    expect(await updateCustomerAction(undefined, { id: "x", displayName: "Ana", isStaff: false })).toEqual(INVALID);
    expect(await updateCustomerAction(undefined, { id: CUST, displayName: "a".repeat(61), isStaff: false })).toEqual(INVALID);
    expect(await updateCustomerAction(undefined, { id: CUST, displayName: "Ana", isStaff: "no" })).toEqual(INVALID);
    expect(await adjustCustomerStampsAction(undefined, { customerId: CUST, delta: 0, reason: "x", requestId: REQ, authorizationId: null })).toEqual(INVALID);
    expect(await adjustCustomerStampsAction(undefined, { customerId: CUST, delta: 1, reason: "", requestId: REQ, authorizationId: null })).toEqual(INVALID);
    expect(await adjustCustomerStampsAction(undefined, { customerId: CUST, delta: 1, reason: "x", requestId: "x", authorizationId: null })).toEqual(INVALID);
    expect(await adjustCustomerStampsAction(undefined, { customerId: CUST, delta: 1, reason: "x", requestId: REQ, authorizationId: "x" })).toEqual(INVALID);
    expect(await reconcileAction(5)).toEqual(INVALID);
    expect(await saveProgramAction(5, DEFAULT_PROGRAM)).toEqual(INVALID);
    expect(h.require).not.toHaveBeenCalled();
    for (const fn of all()) expect(fn).not.toHaveBeenCalled();
  });
});

describe("acciones de administración de clientes: contexto, servicio y revalidación", () => {
  it("guardar el programa pide el contexto del negocio elegido, guarda y revalida /clientes", async () => {
    h.admin.saveProgram.mockResolvedValue(okRes(DEFAULT_PROGRAM));
    const r = await saveProgramAction(ORG, DEFAULT_PROGRAM);
    expect(r).toEqual(okRes(DEFAULT_PROGRAM));
    expect(h.require).toHaveBeenCalledWith(ORG);
    expect(h.admin.saveProgram).toHaveBeenCalledWith(ctx, DEFAULT_PROGRAM);
    expect(h.revalidate).toHaveBeenCalledWith("/clientes", "layout");
  });

  it("editar cliente manda el nombre recortado ('' = sin nombre)", async () => {
    await updateCustomerAction(undefined, { id: CUST, displayName: "  Ana ", isStaff: true });
    expect(h.admin.updateCustomer).toHaveBeenCalledWith(ctx, CUST, { displayName: "Ana", isStaff: true });
    await updateCustomerAction(undefined, { id: CUST, displayName: "", isStaff: false });
    expect(h.admin.updateCustomer).toHaveBeenLastCalledWith(ctx, CUST, { displayName: null, isStaff: false });
    expect(h.revalidate).toHaveBeenCalledWith("/clientes", "layout");
  });

  it("ajustar sellos usa el servicio de caja con el contexto de administración", async () => {
    const data = { ledgerId: u(9), balance: 3, stamps: 3 };
    h.caja.adjustStamps.mockResolvedValue(okRes(data));
    const r = await adjustCustomerStampsAction(undefined, { customerId: CUST, delta: 3, reason: " regalo ", requestId: REQ, authorizationId: null });
    expect(r).toEqual(okRes(data));
    expect(h.caja.adjustStamps).toHaveBeenCalledWith(ctx, { customerId: CUST, delta: 3, reason: "regalo", requestId: REQ, authorizationId: null });
    expect(h.revalidate).toHaveBeenCalledWith("/clientes", "layout");
  });

  it("conciliar llama al servicio y revalida", async () => {
    h.admin.reconcile.mockResolvedValue(okRes({ earned: 1, reversed: 0 }));
    expect(await reconcileAction()).toEqual(okRes({ earned: 1, reversed: 0 }));
    expect(h.require).toHaveBeenCalledWith(null);
    expect(h.revalidate).toHaveBeenCalled();
  });

  it("un fallo del contexto se devuelve tal cual y no se escribe", async () => {
    h.require.mockResolvedValue({ ok: false, error: "forbidden" });
    expect(await saveProgramAction(undefined, DEFAULT_PROGRAM)).toEqual({ ok: false, error: "forbidden" });
    expect(h.admin.saveProgram).not.toHaveBeenCalled();
    expect(h.revalidate).not.toHaveBeenCalled();
  });

  it("un error del servicio no revalida; una excepción es failed sin filtrar texto", async () => {
    h.admin.reconcile.mockResolvedValue({ ok: false, error: "conflict" });
    expect(await reconcileAction()).toEqual({ ok: false, error: "conflict" });
    expect(h.revalidate).not.toHaveBeenCalled();
    h.admin.reconcile.mockRejectedValue(new Error("secreto"));
    expect(await reconcileAction()).toEqual({ ok: false, error: "failed" });
  });
});
