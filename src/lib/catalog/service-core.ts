import type { SupabaseClient } from "@supabase/supabase-js";
import { isBadInputCode } from "../db-error-codes";
import { fetchAllPages } from "./paging";
import { validateName } from "./validate";

// Sin imports de servidor: el seed (con un cliente de servicio) también usa estas funciones.

export type CatalogCtx = { db: SupabaseClient; orgId: string };
export type CatalogError =
  | "unauthenticated"
  | "forbidden"
  | "invalid"
  | "not_found"
  | "conflict"
  | "failed";
/** `missing`: ids de secciones sin precio (solo lo llena activar un producto incompleto). */
export type CatalogFailure = { ok: false; error: CatalogError; missing?: string[] };
export type CatalogResult<T> = { ok: true; data: T } | CatalogFailure;

export const ok = <T>(data: T): CatalogResult<T> => ({ ok: true, data });
export const fail = (error: CatalogError): { ok: false; error: CatalogError } => ({
  ok: false,
  error,
});

const MAX_CENTS = 999_999_999;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
export const cleanName = (v: unknown): string | null =>
  typeof v === "string" ? validateName(v) : null;
export const isCents = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_CENTS;

/** Texto opcional: vacío o solo espacios pasa a null; lo que no es texto es inválido (undefined). */
export function optText(v: unknown): string | null | undefined {
  if (v === null) return null;
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t === "" ? null : t;
}

/**
 * Error de Postgres/PostgREST a resultado. Nunca se filtra el mensaje de la base:
 * solo se registra el código. `refAs`: qué significa 23503 en esa operación (una
 * referencia mala al escribir es `invalid`; algo en uso al borrar sería `conflict`).
 */
/**
 * Todas las filas de una consulta, por páginas. `page` debe traer un orden ESTABLE (único) para
 * que las páginas no salten ni repitan filas.
 */
export async function readAll<T>(
  where: string,
  page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>,
): Promise<CatalogResult<T[]>> {
  const r = await fetchAllPages<T>(page as never);
  return r.ok ? ok(r.data) : dbFail((r.error ?? null) as { code?: string } | null, where);
}

export function dbFail(
  error: { code?: string } | null,
  where: string,
  refAs: "invalid" | "conflict" = "invalid",
): { ok: false; error: CatalogError } {
  const code = error?.code ?? "";
  switch (code) {
    case "42501":
      return fail("forbidden");
    case "23503":
      return fail(refAs);
    case "23505":
      return fail("conflict");
    case "23514":
    case "23502":
      return fail("invalid");
    case "PGRST116":
      return fail("not_found");
    default:
      // Entrada mala (fuera de rango, texto inválido, carácter nulo, demasiado largo).
      if (isBadInputCode(code)) return fail("invalid");
      console.error("catalogo: error de base", where, code || "sin codigo");
      return fail("failed");
  }
}

/** Siguiente sort_order de una lista (máximo + 1; 0 si está vacía). */
export async function nextOrder(
  ctx: CatalogCtx,
  table: string,
  scope: Record<string, string>,
): Promise<CatalogResult<number>> {
  let q = ctx.db.from(table).select("sort_order").eq("org_id", ctx.orgId);
  for (const [k, v] of Object.entries(scope)) q = q.eq(k, v);
  const { data, error } = await q.order("sort_order", { ascending: false }).limit(1);
  if (error) return dbFail(error, `${table}.nextOrder`);
  const top = (data as { sort_order: number }[] | null)?.[0]?.sort_order;
  return ok(typeof top === "number" ? top + 1 : 0);
}

/**
 * Intercambia el lugar de una fila con su vecina en su lista (`scope` fija la lista).
 * Renumera la lista a 0..n-1 en el mismo orden (sort_order, id) antes de intercambiar,
 * así no quedan repetidos ni huecos aunque vinieran de antes. En los extremos no hace nada
 * (salvo normalizar). Las escrituras no son atómicas entre filas: es una pantalla de
 * administración y el orden se autorrepara en el siguiente movimiento (renumera de nuevo).
 */
export async function moveInList(
  ctx: CatalogCtx,
  table: string,
  scope: Record<string, string>,
  id: string,
  dir: "up" | "down",
): Promise<CatalogResult<null>> {
  if (!isUuid(id) || (dir !== "up" && dir !== "down")) return fail("invalid");
  let q = ctx.db.from(table).select("id, sort_order").eq("org_id", ctx.orgId);
  for (const [k, v] of Object.entries(scope)) q = q.eq(k, v);
  const all = await readAll<{ id: string; sort_order: number }>(`${table}.move`, (from, to) =>
    q.order("sort_order", { ascending: true }).order("id", { ascending: true }).range(from, to),
  );
  if (!all.ok) return all;
  const rows = all.data;
  const i = rows.findIndex((r) => r.id === id);
  if (i < 0) return fail("not_found");
  const j = dir === "up" ? i - 1 : i + 1;
  const order = rows.map((r) => r.id);
  if (j >= 0 && j < rows.length) [order[i], order[j]] = [order[j], order[i]];
  for (let pos = 0; pos < order.length; pos++) {
    const current = rows.find((r) => r.id === order[pos])!;
    if (current.sort_order === pos) continue;
    const res = await ctx.db
      .from(table)
      .update({ sort_order: pos })
      .eq("org_id", ctx.orgId)
      .eq("id", order[pos])
      .select("id");
    if (res.error) return dbFail(res.error, `${table}.move`);
    // La fila desapareció a mitad del recorrido (otro admin la borró): no es un permiso.
    if (!res.data || res.data.length === 0) return fail("not_found");
  }
  return ok(null);
}

// ---------------------------------------------------------------- categorías

export type Category = {
  id: string;
  name: string;
  sort_order: number;
  active: boolean;
  image_path: string | null;
};
const CATEGORY_COLS = "id, name, sort_order, active, image_path";

export async function listCategories(ctx: CatalogCtx): Promise<CatalogResult<Category[]>> {
  return readAll<Category>("categories.list", (from, to) =>
    ctx.db
      .from("categories")
      .select(CATEGORY_COLS)
      .eq("org_id", ctx.orgId)
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
}

export async function createCategory(
  ctx: CatalogCtx,
  input: { name: string },
): Promise<CatalogResult<Category>> {
  const name = cleanName(input?.name);
  if (name === null) return fail("invalid");
  const next = await nextOrder(ctx, "categories", {});
  if (!next.ok) return next;
  const { data, error } = await ctx.db
    .from("categories")
    .insert({ org_id: ctx.orgId, name, sort_order: next.data })
    .select(CATEGORY_COLS)
    .single();
  if (error) return dbFail(error, "categories.create");
  return ok(data as Category);
}

export async function updateCategory(
  ctx: CatalogCtx,
  id: string,
  patch: { name?: string },
): Promise<CatalogResult<Category>> {
  if (!isUuid(id) || !patch || typeof patch !== "object") return fail("invalid");
  const set: Record<string, unknown> = {};
  if (patch.name !== undefined) {
    const name = cleanName(patch.name);
    if (name === null) return fail("invalid");
    set.name = name;
  }
  if (Object.keys(set).length === 0) return fail("invalid");
  const { data, error } = await ctx.db
    .from("categories")
    .update(set)
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .select(CATEGORY_COLS);
  if (error) return dbFail(error, "categories.update");
  if (!data || data.length === 0) return fail("not_found");
  return ok(data[0] as Category);
}

export function moveCategory(ctx: CatalogCtx, id: string, dir: "up" | "down") {
  return moveInList(ctx, "categories", {}, id, dir);
}

export async function setCategoryActive(
  ctx: CatalogCtx,
  id: string,
  active: boolean,
): Promise<CatalogResult<Category>> {
  if (!isUuid(id) || typeof active !== "boolean") return fail("invalid");
  const { data, error } = await ctx.db
    .from("categories")
    .update({ active })
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .select(CATEGORY_COLS);
  if (error) return dbFail(error, "categories.active");
  if (!data || data.length === 0) return fail("not_found");
  return ok(data[0] as Category);
}

// ------------------------------------------------------------------ impuestos

export type Tax = { id: string; name: string; rate_bps: number; kind: "rate" | "exempt" };
export type TaxInput = { name: string; rateBps: number; kind: "rate" | "exempt" };
const TAX_COLS = "id, name, rate_bps, kind";

function taxFields(input: TaxInput): { name: string; rate_bps: number; kind: string } | null {
  const name = cleanName(input?.name);
  const { rateBps, kind } = input ?? ({} as TaxInput);
  if (name === null || (kind !== "rate" && kind !== "exempt")) return null;
  if (typeof rateBps !== "number" || !Number.isInteger(rateBps)) return null;
  if (rateBps < 0 || rateBps > 10000) return null;
  if (kind === "exempt" && rateBps !== 0) return null;
  return { name, rate_bps: rateBps, kind };
}

export async function listTaxes(ctx: CatalogCtx): Promise<CatalogResult<Tax[]>> {
  return readAll<Tax>("taxes.list", (from, to) =>
    ctx.db
      .from("taxes")
      .select(TAX_COLS)
      .eq("org_id", ctx.orgId)
      .order("name", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
}

export async function createTax(ctx: CatalogCtx, input: TaxInput): Promise<CatalogResult<Tax>> {
  const f = taxFields(input);
  if (!f) return fail("invalid");
  const { data, error } = await ctx.db
    .from("taxes")
    .insert({ org_id: ctx.orgId, ...f })
    .select(TAX_COLS)
    .single();
  if (error) return dbFail(error, "taxes.create");
  return ok(data as Tax);
}

export async function updateTax(
  ctx: CatalogCtx,
  id: string,
  input: TaxInput,
): Promise<CatalogResult<Tax>> {
  const f = taxFields(input);
  if (!isUuid(id) || !f) return fail("invalid");
  const { data, error } = await ctx.db
    .from("taxes")
    .update(f)
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .select(TAX_COLS);
  if (error) return dbFail(error, "taxes.update");
  if (!data || data.length === 0) return fail("not_found");
  return ok(data[0] as Tax);
}

/**
 * Fija (o quita, con null) la ruta de imagen de una categoría y devuelve la ruta ANTERIOR
 * para que quien llama borre ese archivo después. Va con la sesión de quien llama (RLS).
 */
export async function setCategoryImagePath(
  ctx: CatalogCtx,
  id: string,
  path: string | null,
): Promise<CatalogResult<{ previous: string | null }>> {
  if (!isUuid(id)) return fail("invalid");
  const image = optText(path);
  if (image === undefined) return fail("invalid");
  const cur = await ctx.db
    .from("categories")
    .select("image_path")
    .eq("org_id", ctx.orgId)
    .eq("id", id);
  if (cur.error) return dbFail(cur.error, "categories.imageGet");
  const row = ((cur.data ?? []) as { image_path: string | null }[])[0];
  if (!row) return fail("not_found");
  const { data, error } = await ctx.db
    .from("categories")
    .update({ image_path: image })
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .select("id");
  if (error) return dbFail(error, "categories.imageSet");
  if (!data || data.length === 0) return fail("not_found");
  return ok({ previous: row.image_path });
}

// -------------------------------------------------------------------- mesas

export type DiningTableRow = {
  id: string;
  branch_id: string;
  name: string;
  sort_order: number;
  active: boolean;
};
const TABLE_COLS = "id, branch_id, name, sort_order, active";

/**
 * Mesas de UNA sucursal (activas e inactivas, en su orden). Una mesa nunca se borra (las cuentas
 * la referencian sin cascada): se desactiva. El RLS exige `catalog.manage` para escribir.
 */
export async function listTables(
  ctx: CatalogCtx,
  branchId: string,
): Promise<CatalogResult<DiningTableRow[]>> {
  if (!isUuid(branchId)) return fail("invalid");
  return readAll<DiningTableRow>("dining_tables.list", (from, to) =>
    ctx.db
      .from("dining_tables")
      .select(TABLE_COLS)
      .eq("org_id", ctx.orgId)
      .eq("branch_id", branchId)
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
}

export async function createTable(
  ctx: CatalogCtx,
  branchId: string,
  input: { name: string },
): Promise<CatalogResult<DiningTableRow>> {
  const name = cleanName(input?.name);
  if (!isUuid(branchId) || name === null) return fail("invalid");
  const next = await nextOrder(ctx, "dining_tables", { branch_id: branchId });
  if (!next.ok) return next;
  const { data, error } = await ctx.db
    .from("dining_tables")
    .insert({ org_id: ctx.orgId, branch_id: branchId, name, sort_order: next.data })
    .select(TABLE_COLS)
    .single();
  if (error) return dbFail(error, "dining_tables.create");
  return ok(data as DiningTableRow);
}

export async function updateTable(
  ctx: CatalogCtx,
  branchId: string,
  id: string,
  patch: { name?: string },
): Promise<CatalogResult<DiningTableRow>> {
  if (!isUuid(branchId) || !isUuid(id) || !patch || typeof patch !== "object") return fail("invalid");
  const set: Record<string, unknown> = {};
  if (patch.name !== undefined) {
    const name = cleanName(patch.name);
    if (name === null) return fail("invalid");
    set.name = name;
  }
  if (Object.keys(set).length === 0) return fail("invalid");
  const { data, error } = await ctx.db
    .from("dining_tables")
    .update(set)
    .eq("org_id", ctx.orgId)
    .eq("branch_id", branchId)
    .eq("id", id)
    .select(TABLE_COLS);
  if (error) return dbFail(error, "dining_tables.update");
  if (!data || data.length === 0) return fail("not_found");
  return ok(data[0] as DiningTableRow);
}

export async function setTableActive(
  ctx: CatalogCtx,
  branchId: string,
  id: string,
  active: boolean,
): Promise<CatalogResult<DiningTableRow>> {
  if (!isUuid(branchId) || !isUuid(id) || typeof active !== "boolean") return fail("invalid");
  const { data, error } = await ctx.db
    .from("dining_tables")
    .update({ active })
    .eq("org_id", ctx.orgId)
    .eq("branch_id", branchId)
    .eq("id", id)
    .select(TABLE_COLS);
  if (error) return dbFail(error, "dining_tables.active");
  if (!data || data.length === 0) return fail("not_found");
  return ok(data[0] as DiningTableRow);
}

export function moveTable(ctx: CatalogCtx, branchId: string, id: string, dir: "up" | "down") {
  if (!isUuid(branchId)) return Promise.resolve(fail("invalid"));
  return moveInList(ctx, "dining_tables", { branch_id: branchId }, id, dir);
}

export type BranchRef = { id: string; name: string };

/** Sucursales del negocio (para elegir de cuál se administran las mesas), por nombre. */
export async function listBranches(ctx: CatalogCtx): Promise<CatalogResult<BranchRef[]>> {
  return readAll<BranchRef>("branches.list", (from, to) =>
    ctx.db
      .from("branches")
      .select("id, name")
      .eq("org_id", ctx.orgId)
      .order("name", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
}
