import {
  cleanName,
  dbFail,
  fail,
  isCents,
  isUuid,
  moveInList,
  nextOrder,
  ok,
  readAll,
  type CatalogCtx,
  type CatalogResult,
} from "./service-core";
import { validateGroup } from "./validate";

// Sin imports de servidor (ver service-core.ts).

export type Section = { id: string; group_id: string; name: string; sort_order: number };
export type Modifier = {
  id: string;
  group_id: string;
  section_id: string | null;
  name: string;
  price_cents: number;
  sort_order: number;
  active: boolean;
};
export type Group = {
  id: string;
  name: string;
  min_select: number;
  max_select: number;
  sort_order: number;
  active: boolean;
};
export type GroupWithOptions = Group & { sections: Section[]; modifiers: Modifier[] };

const GROUP_COLS = "id, name, min_select, max_select, sort_order, active";
const SECTION_COLS = "id, group_id, name, sort_order";
const MODIFIER_COLS = "id, group_id, section_id, name, price_cents, sort_order, active";

const bySort = <T extends { sort_order: number; id: string }>(a: T, b: T) =>
  a.sort_order - b.sort_order || (a.id < b.id ? -1 : 1);

export async function listGroups(ctx: CatalogCtx): Promise<CatalogResult<GroupWithOptions[]>> {
  const [g, s, m] = await Promise.all([
    readAll<Group>("groups.list", (from, to) =>
      ctx.db.from("modifier_groups").select(GROUP_COLS).eq("org_id", ctx.orgId).order("id").range(from, to),
    ),
    readAll<Section>("sections.list", (from, to) =>
      ctx.db.from("modifier_sections").select(SECTION_COLS).eq("org_id", ctx.orgId).order("id").range(from, to),
    ),
    readAll<Modifier>("modifiers.list", (from, to) =>
      ctx.db.from("modifiers").select(MODIFIER_COLS).eq("org_id", ctx.orgId).order("id").range(from, to),
    ),
  ]);
  if (!g.ok) return g;
  if (!s.ok) return s;
  if (!m.ok) return m;
  const sections = s.data.sort(bySort);
  const modifiers = m.data.sort(bySort);
  const groups = g.data.sort(bySort).map((grp) => ({
    ...grp,
    sections: sections.filter((x) => x.group_id === grp.id),
    modifiers: modifiers.filter((x) => x.group_id === grp.id),
  }));
  return ok(groups);
}

// ------------------------------------------------------------------- grupos

export async function createGroup(
  ctx: CatalogCtx,
  input: { name: string; minSelect: number; maxSelect: number },
): Promise<CatalogResult<Group>> {
  const name = cleanName(input?.name);
  if (name === null || !validateGroup(input)) return fail("invalid");
  const next = await nextOrder(ctx, "modifier_groups", {});
  if (!next.ok) return next;
  const { data, error } = await ctx.db
    .from("modifier_groups")
    .insert({
      org_id: ctx.orgId,
      name,
      min_select: input.minSelect,
      max_select: input.maxSelect,
      sort_order: next.data,
    })
    .select(GROUP_COLS)
    .single();
  if (error) return dbFail(error, "groups.create");
  return ok(data as Group);
}

export async function updateGroup(
  ctx: CatalogCtx,
  id: string,
  patch: { name?: string; minSelect?: number; maxSelect?: number; active?: boolean },
): Promise<CatalogResult<Group>> {
  if (!isUuid(id) || !patch || typeof patch !== "object") return fail("invalid");
  const set: Record<string, unknown> = {};
  if (patch.name !== undefined) {
    const name = cleanName(patch.name);
    if (name === null) return fail("invalid");
    set.name = name;
  }
  if (patch.active !== undefined) {
    if (typeof patch.active !== "boolean") return fail("invalid");
    set.active = patch.active;
  }
  // null no significa "sin cambio": solo undefined lo es.
  if ((patch.minSelect as unknown) === null || (patch.maxSelect as unknown) === null) {
    return fail("invalid");
  }
  if (patch.minSelect !== undefined || patch.maxSelect !== undefined) {
    // El par se valida junto: si solo llega uno, el otro es el que ya tiene el grupo.
    const cur = await ctx.db
      .from("modifier_groups")
      .select("min_select, max_select")
      .eq("org_id", ctx.orgId)
      .eq("id", id);
    if (cur.error) return dbFail(cur.error, "groups.update");
    const row = (cur.data ?? [])[0] as { min_select: number; max_select: number } | undefined;
    if (!row) return fail("not_found");
    const pair = {
      minSelect: patch.minSelect ?? row.min_select,
      maxSelect: patch.maxSelect ?? row.max_select,
    };
    if (!validateGroup(pair)) return fail("invalid");
    set.min_select = pair.minSelect;
    set.max_select = pair.maxSelect;
  }
  if (Object.keys(set).length === 0) return fail("invalid");
  const { data, error } = await ctx.db
    .from("modifier_groups")
    .update(set)
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .select(GROUP_COLS);
  if (error) return dbFail(error, "groups.update");
  if (!data || data.length === 0) return fail("not_found");
  return ok(data[0] as Group);
}

// ----------------------------------------------------------------- secciones

export async function createSection(
  ctx: CatalogCtx,
  input: { groupId: string; name: string },
): Promise<CatalogResult<Section & { deactivatedProducts: number }>> {
  const name = cleanName(input?.name);
  if (name === null || !isUuid(input?.groupId)) return fail("invalid");
  const next = await nextOrder(ctx, "modifier_sections", { group_id: input.groupId });
  if (!next.ok) return next;
  const { data, error } = await ctx.db
    .from("modifier_sections")
    .insert({ org_id: ctx.orgId, group_id: input.groupId, name, sort_order: next.data })
    .select(SECTION_COLS)
    .single();
  if (error) return dbFail(error, "sections.create");

  // La sección nueva no tiene precio en ningún producto: los productos ACTIVOS que usan
  // el grupo quedarían incompletos, así que se desactivan y se avisa cuántos fueron.
  const links = await readAll<{ product_id: string }>("sections.create.links", (from, to) =>
    ctx.db
      .from("product_modifier_groups")
      .select("product_id")
      .eq("org_id", ctx.orgId)
      .eq("group_id", input.groupId)
      .order("product_id")
      .range(from, to),
  );
  if (!links.ok) return links;
  const productIds = links.data.map((r) => r.product_id);
  let deactivatedProducts = 0;
  if (productIds.length > 0) {
    const off = await ctx.db
      .from("products")
      .update({ active: false })
      .eq("org_id", ctx.orgId)
      .eq("active", true)
      .in("id", productIds)
      .select("id");
    if (off.error) return dbFail(off.error, "sections.create.deactivate");
    deactivatedProducts = (off.data ?? []).length;
  }
  return ok({ ...(data as Section), deactivatedProducts });
}

export async function renameSection(
  ctx: CatalogCtx,
  id: string,
  name: string,
): Promise<CatalogResult<Section>> {
  const clean = cleanName(name);
  if (!isUuid(id) || clean === null) return fail("invalid");
  const { data, error } = await ctx.db
    .from("modifier_sections")
    .update({ name: clean })
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .select(SECTION_COLS);
  if (error) return dbFail(error, "sections.rename");
  if (!data || data.length === 0) return fail("not_found");
  return ok(data[0] as Section);
}

export async function moveSection(
  ctx: CatalogCtx,
  id: string,
  dir: "up" | "down",
): Promise<CatalogResult<null>> {
  if (!isUuid(id)) return fail("invalid");
  const cur = await ctx.db
    .from("modifier_sections")
    .select("group_id")
    .eq("org_id", ctx.orgId)
    .eq("id", id);
  if (cur.error) return dbFail(cur.error, "sections.move");
  const row = (cur.data ?? [])[0] as { group_id: string } | undefined;
  if (!row) return fail("not_found");
  return moveInList(ctx, "modifier_sections", { group_id: row.group_id }, id, dir);
}

// ------------------------------------------------------------------ opciones

export async function createModifier(
  ctx: CatalogCtx,
  input: { groupId: string; sectionId?: string | null; name: string; priceCents: number },
): Promise<CatalogResult<Modifier>> {
  const name = cleanName(input?.name);
  const sectionId = input?.sectionId ?? null;
  if (name === null || !isUuid(input?.groupId) || !isCents(input?.priceCents)) return fail("invalid");
  if (sectionId !== null && !isUuid(sectionId)) return fail("invalid");
  const next = await nextOrder(ctx, "modifiers", { group_id: input.groupId });
  if (!next.ok) return next;
  // La sección debe ser del mismo grupo: lo impone la llave foránea compuesta (23503 -> invalid).
  const { data, error } = await ctx.db
    .from("modifiers")
    .insert({
      org_id: ctx.orgId,
      group_id: input.groupId,
      section_id: sectionId,
      name,
      price_cents: input.priceCents,
      sort_order: next.data,
    })
    .select(MODIFIER_COLS)
    .single();
  if (error) return dbFail(error, "modifiers.create");
  return ok(data as Modifier);
}

export async function updateModifier(
  ctx: CatalogCtx,
  id: string,
  patch: { name?: string; priceCents?: number; sectionId?: string | null },
): Promise<CatalogResult<Modifier>> {
  if (!isUuid(id) || !patch || typeof patch !== "object") return fail("invalid");
  const set: Record<string, unknown> = {};
  if (patch.name !== undefined) {
    const name = cleanName(patch.name);
    if (name === null) return fail("invalid");
    set.name = name;
  }
  if (patch.priceCents !== undefined) {
    if (!isCents(patch.priceCents)) return fail("invalid");
    set.price_cents = patch.priceCents;
  }
  if (patch.sectionId !== undefined) {
    if (patch.sectionId !== null && !isUuid(patch.sectionId)) return fail("invalid");
    set.section_id = patch.sectionId;
  }
  if (Object.keys(set).length === 0) return fail("invalid");
  const { data, error } = await ctx.db
    .from("modifiers")
    .update(set)
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .select(MODIFIER_COLS);
  if (error) return dbFail(error, "modifiers.update");
  if (!data || data.length === 0) return fail("not_found");
  return ok(data[0] as Modifier);
}

export async function setModifierActive(
  ctx: CatalogCtx,
  id: string,
  active: boolean,
): Promise<CatalogResult<Modifier>> {
  if (!isUuid(id) || typeof active !== "boolean") return fail("invalid");
  const { data, error } = await ctx.db
    .from("modifiers")
    .update({ active })
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .select(MODIFIER_COLS);
  if (error) return dbFail(error, "modifiers.active");
  if (!data || data.length === 0) return fail("not_found");
  return ok(data[0] as Modifier);
}

export async function moveModifier(
  ctx: CatalogCtx,
  id: string,
  dir: "up" | "down",
): Promise<CatalogResult<null>> {
  if (!isUuid(id)) return fail("invalid");
  const cur = await ctx.db
    .from("modifiers")
    .select("group_id")
    .eq("org_id", ctx.orgId)
    .eq("id", id);
  if (cur.error) return dbFail(cur.error, "modifiers.move");
  const row = (cur.data ?? [])[0] as { group_id: string } | undefined;
  if (!row) return fail("not_found");
  return moveInList(ctx, "modifiers", { group_id: row.group_id }, id, dir);
}
