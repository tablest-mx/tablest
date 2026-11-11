import { dbFail, fail, isUuid, ok, readAll, type CatalogCtx, type CatalogResult } from "./service-core";
import { validatePromotion, type PromotionInput } from "./validate";

// Sin imports de servidor (ver service-core.ts).

export type Promotion = {
  id: string;
  name: string;
  kind: "x_for_y" | "n_for_price";
  buy_qty: number | null;
  pay_qty: number | null;
  qty: number | null;
  price_cents: number | null;
  days_of_week: number[];
  time_from: string | null;
  time_to: string | null;
  valid_from: string | null;
  valid_to: string | null;
  priority: number;
  combinable: boolean;
  active: boolean;
};
export type PromotionTarget = { id: string; product_id: string; section_id: string | null };
export type PromotionWithTargets = Promotion & { targets: PromotionTarget[] };
export type TargetInput = { productId: string; sectionId: string | null };

const PROMOTION_COLS =
  "id, name, kind, buy_qty, pay_qty, qty, price_cents, days_of_week, time_from, time_to, valid_from, valid_to, priority, combinable, active";
const TARGET_COLS = "id, promotion_id, product_id, section_id";
const MAX_TARGETS = 200;
const MAX_PRIORITY = 1_000_000;

type TargetRow = PromotionTarget & { promotion_id: string };
const toTarget = (t: TargetRow): PromotionTarget => ({
  id: t.id,
  product_id: t.product_id,
  section_id: t.section_id,
});

/**
 * Fila a escribir a partir de una regla ya completa. Valida con `validatePromotion` (los
 * mismos CHECK de la base) y siempre escribe TODOS los campos de ambos tipos: los del otro
 * tipo van en null en la misma sentencia. `days_of_week` nunca es null (23502).
 */
function promotionRow(input: PromotionInput): Record<string, unknown> | null {
  if (!input || typeof input !== "object" || typeof input.name !== "string") return null;
  if (validatePromotion(input).length > 0) return null;
  const priority = input.priority ?? 0;
  const combinable = input.combinable ?? false;
  if (!Number.isInteger(priority) || Math.abs(priority) > MAX_PRIORITY) return null;
  if (typeof combinable !== "boolean") return null;
  const isX = input.kind === "x_for_y";
  return {
    name: input.name.trim(),
    kind: input.kind,
    buy_qty: isX ? input.buyQty : null,
    pay_qty: isX ? input.payQty : null,
    qty: isX ? null : input.qty,
    price_cents: isX ? null : input.priceCents,
    days_of_week: [...input.daysOfWeek].sort((a, b) => a - b),
    time_from: input.timeFrom ?? null,
    time_to: input.timeTo ?? null,
    valid_from: input.validFrom ?? null,
    valid_to: input.validTo ?? null,
    priority,
    combinable,
  };
}

const hhmm = (t: string | null) => (t === null ? null : t.slice(0, 5));

function inputOf(p: Promotion): PromotionInput {
  const base: PromotionInput = {
    name: p.name,
    kind: p.kind,
    daysOfWeek: p.days_of_week,
    timeFrom: hhmm(p.time_from),
    timeTo: hhmm(p.time_to),
    validFrom: p.valid_from,
    validTo: p.valid_to,
    priority: p.priority,
    combinable: p.combinable,
  };
  return p.kind === "x_for_y"
    ? { ...base, buyQty: p.buy_qty ?? undefined, payQty: p.pay_qty ?? undefined }
    : { ...base, qty: p.qty ?? undefined, priceCents: p.price_cents ?? undefined };
}

/**
 * Objetivos válidos: forma, sin repetidos (conflict), productos del negocio y, si hay
 * sección, que sea de un grupo que ese producto ofrece (regla de servicio; la base solo
 * exige que la sección sea del negocio).
 */
async function checkTargets(ctx: CatalogCtx, targets: TargetInput[]): Promise<CatalogResult<null>> {
  if (!Array.isArray(targets) || targets.length > MAX_TARGETS) return fail("invalid");
  const seen = new Set<string>();
  for (const t of targets) {
    if (!t || !isUuid(t.productId) || (t.sectionId !== null && !isUuid(t.sectionId))) {
      return fail("invalid");
    }
    const key = `${t.productId}|${t.sectionId ?? ""}`;
    if (seen.has(key)) return fail("conflict");
    seen.add(key);
  }
  if (targets.length === 0) return ok(null);

  const productIds = [...new Set(targets.map((t) => t.productId))];
  const p = await ctx.db.from("products").select("id").eq("org_id", ctx.orgId).in("id", productIds);
  if (p.error) return dbFail(p.error, "promotions.targets.products");
  if ((p.data ?? []).length !== productIds.length) return fail("invalid");

  const withSection = targets.filter((t) => t.sectionId !== null);
  if (withSection.length === 0) return ok(null);
  const sectionIds = [...new Set(withSection.map((t) => t.sectionId as string))];
  const [s, l] = await Promise.all([
    readAll<{ id: string; group_id: string }>("promotions.targets.sections", (from, to) =>
      ctx.db
        .from("modifier_sections")
        .select("id, group_id")
        .eq("org_id", ctx.orgId)
        .in("id", sectionIds)
        .order("id")
        .range(from, to),
    ),
    readAll<{ product_id: string; group_id: string }>("promotions.targets.links", (from, to) =>
      ctx.db
        .from("product_modifier_groups")
        .select("product_id, group_id")
        .eq("org_id", ctx.orgId)
        .in("product_id", productIds)
        .order("product_id")
        .order("group_id")
        .range(from, to),
    ),
  ]);
  if (!s.ok) return s;
  if (!l.ok) return l;
  const groupOf = new Map(s.data.map((r) => [r.id, r.group_id]));
  const offered = new Set(l.data.map((r) => `${r.product_id}|${r.group_id}`));
  for (const t of withSection) {
    const group = groupOf.get(t.sectionId as string);
    if (!group || !offered.has(`${t.productId}|${group}`)) return fail("invalid");
  }
  return ok(null);
}

async function insertTargets(
  ctx: CatalogCtx,
  promotionId: string,
  targets: TargetInput[],
): Promise<CatalogResult<null>> {
  if (targets.length === 0) return ok(null);
  const { error } = await ctx.db.from("promotion_targets").insert(
    targets.map((t) => ({
      org_id: ctx.orgId,
      promotion_id: promotionId,
      product_id: t.productId,
      section_id: t.sectionId,
    })),
  );
  return error ? dbFail(error, "promotions.targets.insert") : ok(null);
}

async function readTargets(ctx: CatalogCtx, promotionId: string): Promise<CatalogResult<PromotionTarget[]>> {
  const r = await readAll<TargetRow>("promotions.targets.read", (from, to) =>
    ctx.db
      .from("promotion_targets")
      .select(TARGET_COLS)
      .eq("org_id", ctx.orgId)
      .eq("promotion_id", promotionId)
      .order("id")
      .range(from, to),
  );
  return r.ok ? ok(r.data.map(toTarget)) : r;
}

// ------------------------------------------------------------------ lectura

/** Postgres devuelve la hora como HH:MM:SS; el resto del sistema usa HH:MM. */
const normalize = <T extends Promotion>(p: T): T => ({
  ...p,
  time_from: hhmm(p.time_from),
  time_to: hhmm(p.time_to),
});

/** Una promoción con SUS objetivos (la pantalla de edición no necesita los de las demás). */
export async function getPromotion(ctx: CatalogCtx, id: string): Promise<CatalogResult<PromotionWithTargets>> {
  if (!isUuid(id)) return fail("invalid");
  const p = await ctx.db.from("promotions").select(PROMOTION_COLS).eq("org_id", ctx.orgId).eq("id", id);
  if (p.error) return dbFail(p.error, "promotions.get");
  const row = ((p.data ?? []) as Promotion[])[0];
  if (!row) return fail("not_found");
  const t = await readTargets(ctx, id);
  if (!t.ok) return t;
  return ok({ ...normalize(row), targets: t.data });
}

export async function listPromotions(ctx: CatalogCtx): Promise<CatalogResult<PromotionWithTargets[]>> {
  const [p, t] = await Promise.all([
    readAll<Promotion>("promotions.list", (from, to) =>
      ctx.db.from("promotions").select(PROMOTION_COLS).eq("org_id", ctx.orgId).order("id").range(from, to),
    ),
    readAll<TargetRow>("promotions.list.targets", (from, to) =>
      ctx.db.from("promotion_targets").select(TARGET_COLS).eq("org_id", ctx.orgId).order("id").range(from, to),
    ),
  ]);
  if (!p.ok) return p;
  if (!t.ok) return t;
  const targets = t.data;
  const rows = p.data.sort(
    (a, b) => b.priority - a.priority || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1),
  );
  return ok(
    rows.map((r) => ({
      ...normalize(r),
      targets: targets.filter((x) => x.promotion_id === r.id).map(toTarget),
    })),
  );
}

// ----------------------------------------------------------------- escritura

/**
 * Crea la promoción y sus objetivos. Se valida todo antes de escribir. El cliente no puede
 * agrupar dos tablas en una transacción: si los objetivos fallan tras insertar la
 * promoción, se borra la promoción (compensación) y se devuelve el error.
 */
export async function createPromotion(
  ctx: CatalogCtx,
  input: PromotionInput,
  targets: TargetInput[],
): Promise<CatalogResult<PromotionWithTargets>> {
  const row = promotionRow(input);
  if (!row) return fail("invalid");
  const checked = await checkTargets(ctx, targets);
  if (!checked.ok) return checked;

  const { data, error } = await ctx.db
    .from("promotions")
    .insert({ org_id: ctx.orgId, ...row })
    .select(PROMOTION_COLS)
    .single();
  if (error) return dbFail(error, "promotions.create");
  const promo = normalize(data as Promotion);

  const ins = await insertTargets(ctx, promo.id, targets);
  if (!ins.ok) {
    const del = await ctx.db.from("promotions").delete().eq("org_id", ctx.orgId).eq("id", promo.id);
    if (del.error) console.error("catalogo: no se pudo deshacer la promocion", del.error.code ?? "");
    return ins;
  }
  const t = await readTargets(ctx, promo.id);
  if (!t.ok) return t;
  return ok({ ...promo, targets: t.data });
}

/**
 * Edita la regla. El parche se mezcla sobre la fila actual y el resultado completo se
 * valida. Si cambia `kind`, los campos del tipo anterior se descartan y se anulan en la
 * misma sentencia UPDATE.
 */
export async function updatePromotion(
  ctx: CatalogCtx,
  id: string,
  patch: Partial<PromotionInput>,
): Promise<CatalogResult<Promotion>> {
  if (!isUuid(id) || !patch || typeof patch !== "object" || Object.keys(patch).length === 0) {
    return fail("invalid");
  }
  const cur = await ctx.db.from("promotions").select(PROMOTION_COLS).eq("org_id", ctx.orgId).eq("id", id);
  if (cur.error) return dbFail(cur.error, "promotions.update.read");
  const current = ((cur.data ?? []) as Promotion[])[0];
  if (!current) return fail("not_found");

  const merged: PromotionInput = { ...inputOf(current) };
  const kindChanges = patch.kind !== undefined && patch.kind !== current.kind;
  if (kindChanges) {
    delete merged.buyQty;
    delete merged.payQty;
    delete merged.qty;
    delete merged.priceCents;
  }
  const allowed: (keyof PromotionInput)[] = [
    "name", "kind", "buyQty", "payQty", "qty", "priceCents", "daysOfWeek",
    "timeFrom", "timeTo", "validFrom", "validTo", "priority", "combinable",
  ];
  for (const k of allowed) {
    if (patch[k] !== undefined) (merged as Record<string, unknown>)[k] = patch[k];
  }
  const row = promotionRow(merged);
  if (!row) return fail("invalid");

  const { data, error } = await ctx.db
    .from("promotions")
    .update(row)
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .select(PROMOTION_COLS);
  if (error) return dbFail(error, "promotions.update");
  if (!data || data.length === 0) return fail("not_found");
  // Devuelve la regla sin objetivos (los objetivos se leen con listPromotions).
  return ok(normalize(data[0] as Promotion));
}

export async function setPromotionActive(
  ctx: CatalogCtx,
  id: string,
  active: boolean,
): Promise<CatalogResult<Promotion>> {
  if (!isUuid(id) || typeof active !== "boolean") return fail("invalid");
  const { data, error } = await ctx.db
    .from("promotions")
    .update({ active })
    .eq("org_id", ctx.orgId)
    .eq("id", id)
    .select(PROMOTION_COLS);
  if (error) return dbFail(error, "promotions.active");
  if (!data || data.length === 0) return fail("not_found");
  return ok(normalize(data[0] as Promotion)); // sin objetivos, igual que updatePromotion
}

/**
 * Reemplaza los objetivos (borra y vuelve a insertar: un objetivo no se edita en la base).
 * Si la inserción falla tras borrar, se intenta restaurar los anteriores.
 */
export async function setPromotionTargets(
  ctx: CatalogCtx,
  promotionId: string,
  targets: TargetInput[],
): Promise<CatalogResult<PromotionTarget[]>> {
  if (!isUuid(promotionId)) return fail("invalid");
  const checked = await checkTargets(ctx, targets);
  if (!checked.ok) return checked;
  const exists = await ctx.db
    .from("promotions")
    .select("id")
    .eq("org_id", ctx.orgId)
    .eq("id", promotionId);
  if (exists.error) return dbFail(exists.error, "promotions.targets.exists");
  if ((exists.data ?? []).length === 0) return fail("not_found");
  const old = await readTargets(ctx, promotionId);
  if (!old.ok) return old;

  const del = await ctx.db
    .from("promotion_targets")
    .delete()
    .eq("org_id", ctx.orgId)
    .eq("promotion_id", promotionId);
  if (del.error) return dbFail(del.error, "promotions.targets.delete");

  const ins = await insertTargets(ctx, promotionId, targets);
  if (!ins.ok) {
    await insertTargets(
      ctx,
      promotionId,
      old.data.map((t) => ({ productId: t.product_id, sectionId: t.section_id })),
    );
    return ins;
  }
  return readTargets(ctx, promotionId);
}
