import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Client as PgClient } from "pg";
import { adminClient, type OrgWithOwner } from "../helpers";

/**
 * Utilidades compartidas para las pruebas de cuentas del Bloque 3A: catálogo
 * pequeño con forma de Mary Kekas, cuenta nueva con turno abierto y envoltorios
 * de `add_item`. Las pruebas de la Tarea 4 conservan sus propios ayudantes.
 */

const db = () => adminClient();

export async function one<T>(
  q: PromiseLike<{ data: T | null; error: { message: string } | null }>,
  what: string,
): Promise<T> {
  const { data, error } = await q;
  if (error || !data) throw new Error(`${what}: ${error?.message ?? "sin datos"}`);
  return data;
}

export const ins = (table: string, row: Record<string, unknown>, what: string) =>
  one(db().from(table).insert(row).select("id").single<{ id: string }>(), what).then((r) => r.id);

export interface KitchenCatalog {
  quesadilla: string; // Guisado (1..1) y Complementos (0..3)
  bebida: string; // sin grupos
  rajas: string;
  quesillo: string;
  crema: string;
  aguacate: string;
}

/** Catálogo mínimo de un negocio: una quesadilla con opciones y una bebida simple. */
export async function seedKitchenCatalog(orgId: string): Promise<KitchenCatalog> {
  const category = await ins("categories", { org_id: orgId, name: "Antojitos", sort_order: 1 }, "categoría");
  const iva = (
    await one(db().from("taxes").select("id").eq("org_id", orgId).eq("name", "IVA 16 %").single<{ id: string }>(), "IVA")
  ).id;
  const prod = (name: string, base: number) =>
    ins("products", { org_id: orgId, category_id: category, tax_id: iva, name, base_price_cents: base, active: true }, name);
  const quesadilla = await prod("Quesadilla", 4500);
  const bebida = await prod("Agua de horchata", 3500);
  const group = (name: string, min: number, max: number) =>
    ins("modifier_groups", { org_id: orgId, name, min_select: min, max_select: max }, name);
  const guisado = await group("Guisado", 1, 1);
  const complementos = await group("Complementos", 0, 3);
  const opt = (groupId: string, name: string, price: number) =>
    ins("modifiers", { org_id: orgId, group_id: groupId, name, price_cents: price }, name);
  const rajas = await opt(guisado, "Rajas con crema", 0);
  const quesillo = await opt(guisado, "Quesillo", 500);
  const crema = await opt(complementos, "Crema", 800);
  const aguacate = await opt(complementos, "Aguacate", 1200);
  for (const [g, order] of [
    [guisado, 1],
    [complementos, 2],
  ] as const) {
    const { error } = await db()
      .from("product_modifier_groups")
      .insert({ org_id: orgId, product_id: quesadilla, group_id: g, sort_order: order });
    if (error) throw new Error(`grupo del producto: ${error.message}`);
  }
  return { quesadilla, bebida, rajas, quesillo, crema, aguacate };
}

export interface FreshOrder {
  branch: string;
  shift: string;
  orderId: string;
  version: number;
}

/** Cuenta para llevar nueva, en una sucursal nueva con turno abierto. */
export async function freshOrder(org: OrgWithOwner, client: SupabaseClient = org.client): Promise<FreshOrder> {
  const branch = await ins("branches", { org_id: org.orgId, name: `Sucursal ${randomUUID().slice(0, 6)}` }, "sucursal");
  const shiftRes = await org.client.rpc("open_shift", { p_org: org.orgId, p_branch: branch, p_opening_cash_cents: 50000 });
  if (shiftRes.error) throw new Error(`open_shift: ${shiftRes.error.message}`);
  const res = await client.rpc("open_order", {
    p_org: org.orgId,
    p_branch: branch,
    p_kind: "takeout",
    p_table: null,
    p_customer_name: null,
  });
  if (res.error) throw new Error(`open_order: ${res.error.message}`);
  const order = res.data as { order_id: string; version: number };
  return { branch, shift: (shiftRes.data as { shift_id: string }).shift_id, orderId: order.order_id, version: order.version };
}

/** `add_item` que debe salir bien; actualiza `o.version`. */
export async function addOk(
  org: string,
  client: SupabaseClient,
  o: { orderId: string; version: number },
  product: string,
  qty: number,
  modifiers: string[],
  note: string | null = null,
): Promise<{ item_id: string; version: number }> {
  const res = await client.rpc("add_item", {
    p_org: org,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_product: product,
    p_qty: qty,
    p_note: note,
    p_modifier_ids: modifiers,
  });
  if (res.error) throw new Error(`add_item: ${res.error.message}`);
  const out = res.data as { item_id: string; version: number };
  o.version = out.version;
  return out;
}

/**
 * Comprobante de gerente emitido con el rol de servicio (Bloque 3B): inserta la fila de
 * `pin_authorizations` tal como la dejaría `pin_authorize` tras un PIN correcto, sin pasar
 * por el PIN (eso lo cubren `orders_receipt.test.ts` y `orders_void.test.ts`). Lo firma el
 * dueño de `org` (tiene todos los permisos); lo pide `requester` (membresía; por omisión
 * el propio dueño). Vence en 2 minutos. Devuelve el id del comprobante.
 */
export async function receipt(
  org: OrgWithOwner,
  permission: string,
  subject: string,
  version: number | null,
  reason: string | null,
  amountCents: number | null,
  requester: string = org.membershipId,
): Promise<string> {
  return ins(
    "pin_authorizations",
    {
      org_id: org.orgId,
      authorized_by: org.membershipId,
      requested_by: requester,
      permission_key: permission,
      subject_id: subject,
      subject_version: version,
      subject_reason: reason,
      subject_amount_cents: amountCents,
      expires_at: new Date(Date.now() + 120_000).toISOString(),
    },
    "comprobante",
  );
}

export interface MaryKekasCatalog {
  pambazo: string; // base 0; guisado Roja 7000, Verde 5000; extra Verde 1500
  quesadilla: string; // base 0; guisado Roja 5000, Verde 4000; extra Verde 1000
  refresco: string; // 3500, sin grupos
  sectionRoja: string; // sección del grupo Guisado
  sectionVerde: string;
  tinga: string; // Guisado, sección Roja
  rajas: string; // Guisado, sección Verde
  chicharron: string; // Guisado, sección Verde
  extraRajas: string; // Guisado extra, sección Verde (otra sección: es de otro grupo)
  crema: string; // Complementos, 800
  promo3x2: string; // "3x2 en pambazos tradicionales" (producto entero)
  promo3x100: string; // "3x$100 en quesadillas sección verde"
}

/**
 * Catálogo con la forma del de Mary Kekas y sus DOS promociones (Bloque 3B, Tarea 4):
 * pambazo y quesadilla con Guisado obligatorio (1..1, por sección), Guisado extra (0..10,
 * por sección) y Complementos (0..3, precio fijo), más un refresco. Las promociones nacen
 * válidas TODOS los días y sin horario (en el negocio real son miércoles/jueves y
 * martes/miércoles): cada prueba cambia días, horario o vigencia cuando lo necesita.
 */
export async function seedMaryKekasPromos(orgId: string): Promise<MaryKekasCatalog> {
  const category = await ins("categories", { org_id: orgId, name: "Mary Kekas", sort_order: 9 }, "categoría");
  const iva = (
    await one(db().from("taxes").select("id").eq("org_id", orgId).eq("name", "IVA 16 %").single<{ id: string }>(), "IVA")
  ).id;
  const prod = (name: string, base: number) =>
    ins("products", { org_id: orgId, category_id: category, tax_id: iva, name, base_price_cents: base, active: true }, name);
  const pambazo = await prod("Pambazo", 0);
  const quesadilla = await prod("Quesadilla MK", 0);
  const refresco = await prod("Refrescos Coca", 3500);
  const group = (name: string, min: number, max: number) =>
    ins("modifier_groups", { org_id: orgId, name, min_select: min, max_select: max }, name);
  const guisado = await group("Guisado MK", 1, 1);
  const extra = await group("Guisado extra MK", 0, 10);
  const complementos = await group("Complementos MK", 0, 3);
  const section = (groupId: string, name: string) =>
    ins("modifier_sections", { org_id: orgId, group_id: groupId, name }, name);
  const sectionRoja = await section(guisado, "Roja");
  const sectionVerde = await section(guisado, "Verde");
  const extraVerde = await section(extra, "Verde");
  const opt = (groupId: string, sectionId: string | null, name: string, price = 0) =>
    ins("modifiers", { org_id: orgId, group_id: groupId, section_id: sectionId, name, price_cents: price }, name);
  const tinga = await opt(guisado, sectionRoja, "Tinga de pollo");
  const rajas = await opt(guisado, sectionVerde, "Rajas con crema MK");
  const chicharron = await opt(guisado, sectionVerde, "Chicharrón en salsa verde");
  const extraRajas = await opt(extra, extraVerde, "Rajas extra");
  const crema = await opt(complementos, null, "Crema MK", 800);
  const prices: [string, string, string, number][] = [
    [pambazo, guisado, sectionRoja, 7000],
    [pambazo, guisado, sectionVerde, 5000],
    [pambazo, extra, extraVerde, 1500],
    [quesadilla, guisado, sectionRoja, 5000],
    [quesadilla, guisado, sectionVerde, 4000],
    [quesadilla, extra, extraVerde, 1000],
  ];
  for (const product of [pambazo, quesadilla]) {
    for (const [g, order] of [
      [guisado, 1],
      [extra, 2],
      [complementos, 3],
    ] as const) {
      const { error } = await db()
        .from("product_modifier_groups")
        .insert({ org_id: orgId, product_id: product, group_id: g, sort_order: order });
      if (error) throw new Error(`grupo del producto: ${error.message}`);
    }
  }
  for (const [product_id, group_id, section_id, price_cents] of prices) {
    const { error } = await db().from("section_prices").insert({ org_id: orgId, product_id, group_id, section_id, price_cents });
    if (error) throw new Error(`precio de sección: ${error.message}`);
  }
  const promo3x2 = await ins(
    "promotions",
    { org_id: orgId, name: "3x2 en pambazos tradicionales", kind: "x_for_y", buy_qty: 3, pay_qty: 2 },
    "3x2",
  );
  const promo3x100 = await ins(
    "promotions",
    { org_id: orgId, name: "3x$100 en quesadillas sección verde", kind: "n_for_price", qty: 3, price_cents: 10000 },
    "3x$100",
  );
  await ins("promotion_targets", { org_id: orgId, promotion_id: promo3x2, product_id: pambazo, section_id: null }, "objetivo 3x2");
  await ins(
    "promotion_targets",
    { org_id: orgId, promotion_id: promo3x100, product_id: quesadilla, section_id: sectionVerde },
    "objetivo 3x$100",
  );
  return {
    pambazo, quesadilla, refresco, sectionRoja, sectionVerde,
    tinga, rajas, chicharron, extraRajas, crema, promo3x2, promo3x100,
  };
}

/**
 * SOLO PARA PRUEBAS: fija `order_items.created_at` (inmutable para todos, también para el
 * rol de servicio) conectándose como dueño de la tabla y desactivando el disparador dentro
 * de UNA transacción: el `alter table` toma un candado que hace esperar a cualquier otra
 * escritura de líneas, así que nadie más ve el disparador apagado. Sirve para probar la
 * vigencia de una promoción según la hora en que se agregó la línea. No recalcula la
 * cuenta: después hay que provocar un recálculo (`recalcOrder` o cualquier cambio).
 */
export async function setItemsCreatedAt(pg: PgClient, itemIds: string[], iso: string): Promise<void> {
  await pg.query("begin");
  try {
    await pg.query("alter table public.order_items disable trigger order_items_guard");
    await pg.query("update public.order_items set created_at = $2::timestamptz where id = any ($1::uuid[])", [itemIds, iso]);
    await pg.query("alter table public.order_items enable trigger order_items_guard");
    await pg.query("commit");
  } catch (e) {
    await pg.query("rollback");
    throw e;
  }
}

export interface PaidOrder {
  order_id: string;
  folio: number;
  version: number;
  total_cents: number;
  tip_cents: number;
  change_cents: number;
  sent_round: number | null;
  closed_at: string;
}

/**
 * Cobra el total de una cuenta abierta en efectivo exacto (sin propina ni cambio) con
 * `pay_order` (Bloque 3B, Tarea 5); una cuenta de total 0 se cierra sin pagos. Lee el total
 * con el rol de servicio, cobra con `client` (por omisión el dueño) y actualiza `o.version`.
 * Para las pruebas de reembolsos, corte y capa de aplicación (Tareas 6 a 8).
 */
export async function payCash(
  org: OrgWithOwner,
  o: { orderId: string; version: number; branch: string },
  client: SupabaseClient = org.client,
  requestId: string = randomUUID(),
): Promise<PaidOrder> {
  const { total_cents } = await one(
    db().from("orders").select("total_cents").eq("id", o.orderId).single<{ total_cents: number }>(),
    "total de la cuenta",
  );
  const payments =
    total_cents === 0
      ? []
      : [{ method: "cash", amount_cents: total_cents, tip_cents: 0, received_cents: total_cents, reference: null }];
  const res = await client.rpc("pay_order", {
    p_org: org.orgId,
    p_branch: o.branch,
    p_order: o.orderId,
    p_expected_version: o.version,
    p_payments: payments,
    p_request_id: requestId,
  });
  if (res.error) throw new Error(`pay_order: ${res.error.message}`);
  const out = res.data as PaidOrder;
  o.version = out.version;
  return out;
}

/** Recalcula una cuenta con el rol de servicio (la interna `_recalc_order`), sin cambiar su versión. */
export async function recalcOrder(orgId: string, o: { orderId: string; version: number }): Promise<Record<string, number>> {
  const res = await db().rpc("_recalc_order", { p_org: orgId, p_order: o.orderId, p_version: o.version });
  if (res.error) throw new Error(`_recalc_order: ${res.error.message}`);
  return res.data as Record<string, number>;
}

/**
 * `close_shift` con la firma del Bloque 3B (0029) para las pruebas que solo cuentan efectivo:
 * terminal y transferencia contados en 0 y sin presentes para el reparto. La sucursal es la
 * del turno si es de `org`; si no (turno inexistente o de otro negocio), la sucursal
 * principal de `org`, para que la base responda por el turno y no por la sucursal.
 */
export async function closeShiftIn(
  client: SupabaseClient,
  org: string,
  shift: string,
  countedCash: number | null,
  note: string | null = null,
) {
  const own = await db().from("shifts").select("branch_id").eq("org_id", org).eq("id", shift).maybeSingle<{ branch_id: string }>();
  const branch =
    own.data?.branch_id ??
    (await db().from("branches").select("id").eq("org_id", org).order("id").limit(1).maybeSingle<{ id: string }>()).data
      ?.id ??
    null;
  return client.rpc("close_shift", {
    p_org: org,
    p_branch: branch,
    p_shift: shift,
    p_counted_cash_cents: countedCash,
    p_counted_card_cents: 0,
    p_counted_transfer_cents: 0,
    p_note: note,
    p_tip_members: [],
  });
}
