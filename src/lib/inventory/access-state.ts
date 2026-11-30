// Estado de acceso de una pantalla de /inventario (puro, sin imports de servidor). Lo arma
// `app/inventario/_lib/access.ts` con el contexto real y lo pintan las pantallas con `AccessNotice`.

import type { InvCtx, InvError, InvResult } from "./types";

/** `searchParams` de una página de Next (asíncrono: la página lo espera y se lo pasa a quien lo lea). */
export type SearchParams = Record<string, string | string[] | undefined>;

/** Lo que una pantalla recibe al abrir: o puede trabajar, o hay un estado que mostrar en su lugar. */
export type InventoryAccess =
  /** Permiso, cuenta con correo y sucursal elegida. `canManage`: además tiene `inventory.manage`. */
  | { state: "ok"; ctx: InvCtx; branchId: string; canManage: boolean }
  /** Permiso y cuenta correctos, pero no hay una sucursal elegible: estado vacío, no un error. */
  | { state: "noBranch"; ctx: InvCtx; canManage: boolean }
  /** Sin permiso, o cuenta de empleado (PIN): nunca ve costos. */
  | { state: "noAccess" }
  /** Falló algo más; llave cerrada, nunca texto de la base. */
  | { state: "error"; error: InvError };

export type InventoryNotice = Exclude<InventoryAccess, { state: "ok" }>;

const first = (v: string | string[] | undefined): string | null => {
  const one = Array.isArray(v) ? v[0] : v;
  return typeof one === "string" && one !== "" ? one : null;
};

/** Negocio (`?org=`) y sucursal (`?branch=`) pedidos en la dirección: el primer valor de cada uno, o null. */
export function scopeFrom(sp: SearchParams | null | undefined): { org: string | null; branch: string | null } {
  return { org: first(sp?.org), branch: first(sp?.branch) };
}

/**
 * Decide qué ve una pantalla a partir del contexto de lectura que resolvió la base (RLS incluido).
 * `canManage` solo cuenta con un `true` estricto. Sin permiso (`forbidden`) es acceso denegado; la
 * falta de sucursal elegible es su propio estado; lo demás son errores con llave cerrada.
 */
export function inventoryAccessFrom(read: InvResult<InvCtx>, canManage: boolean): InventoryAccess {
  if (!read.ok) return read.error === "forbidden" ? { state: "noAccess" } : { state: "error", error: read.error };
  const manage = canManage === true;
  const branchId = read.data.branchId;
  return branchId ? { state: "ok", ctx: read.data, branchId, canManage: manage } : { state: "noBranch", ctx: read.data, canManage: manage };
}

/** Llave de `inventario.*` que explica el estado (relativa al namespace `inventario`). */
export function accessNoticeKey(notice: InventoryNotice): string {
  switch (notice.state) {
    case "noAccess":
      return "noAccess";
    case "noBranch":
      return "noBranch";
    case "error":
      return `errors.${notice.error}`;
  }
}
