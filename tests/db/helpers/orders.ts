import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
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
