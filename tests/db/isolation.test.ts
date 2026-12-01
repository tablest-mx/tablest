import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";

/**
 * COMPUERTA DE AISLAMIENTO ENTRE NEGOCIOS (especificación, secciones 1 y 5).
 *
 * Los ataques se hacen por la API real (PostgREST) con usuarios reales y su JWT
 * firmado. Toda verificación se hace por fuera, con una conexión de administrador
 * a Postgres: una escritura cruzada se considera denegada solo si (a) la API
 * respondió 42501 o 0 filas Y (b) los datos del negocio atacado quedaron idénticos.
 * Así un "0 filas" no puede esconder un cambio real, ni un error esconder una fuga.
 *
 * Las escrituras por la API van SIN `returning` (sin `.select()`): pedir las filas
 * de vuelta haría intervenir a la política de lectura y podría tapar una política
 * de escritura rota. Por la misma razón hay además ataques en SQL directo SIN
 * `where` (rol y claims del mismo usuario, en una transacción que se revierte):
 * un `update`/`delete` con filtro siempre pasa también por la política de lectura,
 * así que solo el ataque sin filtro prueba cada política de escritura por sí sola.
 * La API no permite escrituras sin filtro (safeupdate), pero eso es configuración
 * del servidor, no una política: el aislamiento no debe depender de ello.
 *
 * Las tablas se descubren en el catálogo: toda tabla de `public` con columna
 * `org_id`, más `orgs` (cuya columna de negocio es `id`). Una tabla nueva entra
 * sola; si la batería no tiene datos de ella en ambos negocios, falla y obliga a
 * sembrarlos en `seedOrgData`.
 *
 * Si esta suite falla, NO se debilita la prueba: se corrige la política.
 */

const env = loadLocalEnv();

// ---------------------------------------------------------------------------
// Descubrimiento en el catálogo (antes de declarar las pruebas)
// ---------------------------------------------------------------------------

interface Column {
  name: string;
  type: string;
  enumLabels: string[] | null;
  hasDefault: boolean;
  generated: boolean;
  isPk: boolean;
  /** Privilegios de columna del rol `authenticated`. */
  sel: boolean;
  ins: boolean;
  upd: boolean;
}

interface OrgTable {
  name: string;
  /** Columna que dice de qué negocio es la fila. */
  orgCol: string;
  columns: Column[];
  /** Columnas que `authenticated` puede leer, listas para `select(...)`. */
  selectList: string;
}

async function discoverOrgTables(): Promise<OrgTable[]> {
  const client = new Client({ connectionString: env.dbUrl });
  await client.connect();
  try {
    const { rows } = await client.query<
      { table: string; org_col: string } & Omit<Column, "enumLabels" | "hasDefault" | "isPk"> & {
          enum_labels: string[] | null;
          has_default: boolean;
          is_pk: boolean;
        }
    >(
      `select c.relname as "table",
              case when c.relname = 'orgs' then 'id' else 'org_id' end as org_col,
              a.attname as name,
              format_type(a.atttypid, a.atttypmod) as type,
              (select array_agg(e.enumlabel::text order by e.enumsortorder)
                 from pg_enum e where e.enumtypid = a.atttypid) as enum_labels,
              a.atthasdef as has_default,
              (a.attgenerated <> '' or a.attidentity <> '') as generated,
              coalesce(a.attnum = any (pk.conkey), false) as is_pk,
              has_column_privilege('authenticated', c.oid, a.attnum, 'select') as sel,
              has_column_privilege('authenticated', c.oid, a.attnum, 'insert') as ins,
              has_column_privilege('authenticated', c.oid, a.attnum, 'update') as upd
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
         left join pg_constraint pk on pk.conrelid = c.oid and pk.contype = 'p'
        where n.nspname = 'public'
          and c.relkind in ('r', 'p')
          and (c.relname = 'orgs'
               or exists (select 1 from pg_attribute o
                           where o.attrelid = c.oid and o.attname = 'org_id' and not o.attisdropped))
        order by c.relname, a.attnum`,
    );
    const byTable = new Map<string, OrgTable>();
    for (const r of rows) {
      let t = byTable.get(r.table);
      if (!t) {
        t = { name: r.table, orgCol: r.org_col, columns: [], selectList: "" };
        byTable.set(r.table, t);
      }
      t.columns.push({
        name: r.name,
        type: r.type,
        enumLabels: r.enum_labels,
        hasDefault: r.has_default,
        generated: r.generated,
        isPk: r.is_pk,
        sel: r.sel,
        ins: r.ins,
        upd: r.upd,
      });
    }
    for (const t of byTable.values()) {
      t.selectList = t.columns
        .filter((c) => c.sel)
        .map((c) => c.name)
        .join(",");
    }
    return [...byTable.values()];
  } finally {
    await client.end();
  }
}

const TABLES = await discoverOrgTables();

// ---------------------------------------------------------------------------
// Datos de prueba: dos negocios con dueño, y usuarios sin acceso
// ---------------------------------------------------------------------------

let db: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
/** Usuario real sin ninguna membresía. */
let outsider: TestUser;
/** Usuario cuya única membresía (de dueño, en A) está desactivada. */
let inactive: TestUser;
/** Usuario con dos negocios: dueño en A y mesero (sin ningún permiso) en B. */
let dual: TestUser;
/** Usuario real sin membresía que nadie usa para iniciar ataques: sirve de `user_id` válido. */
let spare: TestUser;

/**
 * Siembra en un negocio lo que `createOrgWithOwner` no crea. Cuando llegue una
 * tabla nueva con `org_id`, la prueba "hay datos en ambos negocios" fallará hasta
 * que se agregue aquí una fila suya.
 */
/** Lunes de la semana de horario sembrada (Tarea 4). */
const SEEDED_WEEK_START = "2026-11-16";

async function seedOrgData(org: OrgWithOwner): Promise<void> {
  await db.query(
    "insert into public.access_log (org_id, membership_id, event) values ($1, $2, 'login')",
    [org.orgId, org.membershipId],
  );
  // Comprobante de autorización con PIN (Tarea 6): solo lo escribe el servidor.
  await db.query(
    `insert into public.pin_authorizations (org_id, authorized_by, requested_by, permission_key, expires_at)
     values ($1, $2, $2, 'sale.cancel', now() + interval '2 minutes')`,
    [org.orgId, org.membershipId],
  );
  // Fallo de autorización con PIN (ronda 1 de la Tarea 6): solo lo escribe el servidor.
  await db.query(
    "insert into public.pin_authorize_failures (org_id, membership_id, requester_id) values ($1, $2, $2)",
    [org.orgId, org.membershipId],
  );
  // Catálogo (Bloque 2): los impuestos por defecto los siembra el disparador de orgs.
  await db.query("insert into public.categories (org_id, name, sort_order) values ($1, 'Antojitos', 1)", [
    org.orgId,
  ]);
  await db.query(
    `insert into public.products (org_id, category_id, tax_id, name, base_price_cents)
     select $1, c.id, t.id, 'Quesadilla', 4000
       from public.categories c
       join public.taxes t on t.org_id = c.org_id and t.name = 'IVA 16 %'
      where c.org_id = $1 and c.name = 'Antojitos'`,
    [org.orgId],
  );
  // Modificadores (Bloque 2, Tarea 2): un grupo "Guisado" con dos secciones y sus
  // opciones, un grupo "Complementos" sin secciones, la ligadura del guisado al
  // producto y el precio de UNA de sus secciones. "Complementos" sin ligar y la
  // sección "Roja" sin precio quedan libres a propósito: son las filas válidas que
  // usan los ataques de inserción (ver PROBE_ROWS).
  const idOf = async (sql: string, params: unknown[]) =>
    (await db.query<{ id: string }>(sql, params)).rows[0].id;
  const productId = await idOf(
    "select id from public.products where org_id = $1 and name = 'Quesadilla'",
    [org.orgId],
  );
  const group = (name: string, min: number, max: number, sort: number) =>
    idOf(
      `insert into public.modifier_groups (org_id, name, min_select, max_select, sort_order)
       values ($1, $2, $3, $4, $5) returning id`,
      [org.orgId, name, min, max, sort],
    );
  const section = (groupId: string, name: string, sort: number) =>
    idOf(
      `insert into public.modifier_sections (org_id, group_id, name, sort_order)
       values ($1, $2, $3, $4) returning id`,
      [org.orgId, groupId, name, sort],
    );
  const guisadoId = await group("Guisado", 1, 1, 1);
  const complementosId = await group("Complementos", 0, 5, 2);
  const verdeId = await section(guisadoId, "Verde", 1);
  const rojaId = await section(guisadoId, "Roja", 2);
  await db.query(
    `insert into public.modifiers (org_id, group_id, section_id, name, price_cents, sort_order) values
       ($1, $2, $3, 'Chorizo', 0, 1),
       ($1, $2, $4, 'Tinga de res', 0, 2),
       ($1, $5, null, 'Crema', 800, 1)`,
    [org.orgId, guisadoId, verdeId, rojaId, complementosId],
  );
  await db.query(
    "insert into public.product_modifier_groups (org_id, product_id, group_id, sort_order) values ($1, $2, $3, 1)",
    [org.orgId, productId, guisadoId],
  );
  await db.query(
    `insert into public.section_prices (org_id, product_id, group_id, section_id, price_cents)
     values ($1, $2, $3, $4, 4000)`,
    [org.orgId, productId, guisadoId, verdeId],
  );
  // Promociones (Bloque 2, Tarea 3): una promoción con un objetivo (el producto sin
  // sección). La sección "Roja" libre sirve a la fila de ataque de promotion_targets.
  const promotionId = await idOf(
    `insert into public.promotions (org_id, name, kind, buy_qty, pay_qty, days_of_week, priority)
     values ($1, '3x2 en quesadillas', 'x_for_y', 3, 2, '{3,4}', 1) returning id`,
    [org.orgId],
  );
  await db.query(
    "insert into public.promotion_targets (org_id, promotion_id, product_id) values ($1, $2, $3)",
    [org.orgId, promotionId, productId],
  );
  // Mesas (Bloque 3A, Tarea 1): una mesa en la sucursal del negocio.
  await db.query(
    "insert into public.dining_tables (org_id, branch_id, name, sort_order) values ($1, $2, 'Mesa 1', 1)",
    [org.orgId, org.branchId],
  );
  // Turnos y movimientos de efectivo (Bloque 3A, Tarea 2): solo los escribe el
  // servidor (aquí, el administrador). Un turno abierto con un movimiento.
  const shiftId = await idOf(
    `insert into public.shifts (org_id, branch_id, opened_by, opening_cash_cents)
     values ($1, $2, $3, 50000) returning id`,
    [org.orgId, org.branchId, org.membershipId],
  );
  await db.query(
    `insert into public.cash_movements (org_id, branch_id, shift_id, kind, amount_cents, reason, created_by)
     values ($1, $2, $3, 'out', 1000, 'Compra de hielo', $4)`,
    [org.orgId, org.branchId, shiftId, org.membershipId],
  );
  // Cuentas (Bloque 3A, Tarea 3): solo las escribe el servidor (aquí, el administrador).
  // Una cuenta abierta en la mesa sembrada, con una línea (la quesadilla) y una opción
  // elegida (el chorizo). Los disparadores permiten estas inserciones: cuenta abierta,
  // línea sin enviar.
  const orderId = await idOf(
    `insert into public.orders (org_id, branch_id, shift_id, kind, table_id, opened_by)
     select $1, $2, $3, 'dine_in', t.id, $4
       from public.dining_tables t where t.org_id = $1 and t.name = 'Mesa 1'
     returning id`,
    [org.orgId, org.branchId, shiftId, org.membershipId],
  );
  const itemId = await idOf(
    `insert into public.order_items (org_id, order_id, product_id, name_snapshot, base_price_cents,
                                    tax_rate_bps, tax_kind, qty, added_by, line_total_cents, tax_cents)
     values ($1, $2, $3, 'Quesadilla', 4000, 1600, 'rate', 1, $4, 4000, 552) returning id`,
    [org.orgId, orderId, productId, org.membershipId],
  );
  await db.query(
    `insert into public.order_item_modifiers (org_id, item_id, modifier_id, name_snapshot, section_name_snapshot, price_cents)
     select $1, $2, m.id, 'Chorizo', 'Verde', 0 from public.modifiers m where m.org_id = $1 and m.name = 'Chorizo'`,
    [org.orgId, itemId],
  );
  // Ajustes de cuenta (Bloque 3B, Tarea 3): solo los escriben las funciones (aquí, el
  // administrador). El descuento manual de la cuenta sembrada; la promoción quitada queda
  // libre a propósito para la fila de ataque (ver PROBE_ROWS).
  await db.query(
    `insert into public.order_adjustments (org_id, order_id, kind, amount_cents, percent_bps, reason, created_by)
     values ($1, $2, 'discount', 400, 1000, 'Cliente frecuente', $3)`,
    [org.orgId, orderId, org.membershipId],
  );
  // Pagos y folio (Bloque 3B, Tarea 5): solo los escribe `pay_order` (aquí, el
  // administrador). Un pago de la cuenta sembrada (abierta: el disparador lo permite) y el
  // contador de folio de la sucursal. Una segunda sucursal sin contador queda libre a
  // propósito para la fila de ataque de folio_counters (ver PROBE_ROWS).
  await db.query(
    `insert into public.payments (org_id, branch_id, shift_id, order_id, position, method, amount_cents,
                                  tip_cents, received_cents, change_cents, created_by)
     values ($1, $2, $3, $4, 1, 'cash', 3600, 500, 5000, 900, $5)`,
    [org.orgId, org.branchId, shiftId, orderId, org.membershipId],
  );
  await db.query("insert into public.folio_counters (org_id, branch_id, last_folio) values ($1, $2, 1)", [
    org.orgId,
    org.branchId,
  ]);
  const freeBranchId = await idOf(
    "insert into public.branches (org_id, name) values ($1, 'Sucursal sin folio') returning id",
    [org.orgId],
  );
  // Reembolsos (Bloque 3B, Tarea 6): solo sobre una venta cerrada, así que se cobra una
  // cuenta para llevar de verdad (por la API, como el dueño: abrir, agregar, cobrar) y se le
  // hace un reembolso parcial con `refund_order`. Queda margen para la fila de ataque
  // (un segundo reembolso; ver PROBE_ROWS).
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    const res = await org.client.rpc(fn, args);
    if (res.error) throw new Error(`siembra ${fn}: ${res.error.message}`);
    return res.data as Record<string, unknown>;
  };
  const sale = await rpc("open_order", {
    p_org: org.orgId, p_branch: org.branchId, p_kind: "takeout", p_table: null, p_customer_name: null,
  });
  const saleOrderId = sale.order_id as string;
  const chorizoId = await idOf("select id from public.modifiers where org_id = $1 and name = 'Chorizo'", [org.orgId]);
  const added = await rpc("add_item", {
    p_org: org.orgId, p_order: saleOrderId, p_expected_version: sale.version, p_product: productId,
    p_qty: 1, p_note: null, p_modifier_ids: [chorizoId],
  });
  const saleTotal = (
    await db.query<{ total: number }>("select total_cents as total from public.orders where id = $1", [saleOrderId])
  ).rows[0].total;
  await rpc("pay_order", {
    p_org: org.orgId, p_branch: org.branchId, p_order: saleOrderId, p_expected_version: added.version,
    p_payments: [{ method: "cash", amount_cents: saleTotal, tip_cents: 300, received_cents: saleTotal + 300, reference: null }],
    p_request_id: randomUUID(),
  });
  await rpc("refund_order", {
    p_org: org.orgId, p_branch: org.branchId, p_order: saleOrderId, p_amount_cents: 1000, p_tip_cents: 100,
    p_method: "cash", p_reason: "Cliente inconforme", p_request_id: randomUUID(),
  });
  // Impuesto que llevaría la fila de ataque (un segundo reembolso de 500), según la base.
  const probeRefundTax = (
    await db.query<{ tax: number }>(
      `select public._refund_tax(o.total_cents, o.tax_cents, r.amount_cents, r.tax_cents, 500) as tax
         from public.orders o join public.refunds r on r.org_id = o.org_id and r.order_id = o.id
        where o.id = $1`,
      [saleOrderId],
    )
  ).rows[0].tax;
  // Propinas (Bloque 3B, Tarea 1): modo "staff" con dos áreas; solo las escribe el
  // servidor (aquí, el administrador). La configuración de propinas la usa también
  // la membresía del dueño (su área). La zona horaria nace con la sucursal.
  await db.query("insert into public.tip_settings (org_id, mode) values ($1, 'staff')", [org.orgId]);
  await db.query(
    `insert into public.tip_areas (org_id, name, share_bps, sort_order) values
       ($1, 'Servicio', 7000, 1), ($1, 'Cocina', 3000, 2)`,
    [org.orgId],
  );
  // Reparto de propinas (Bloque 3B, Tarea 7): solo lo escribe `close_shift` justo antes de
  // cerrar (aquí, el administrador, con el turno sembrado aún abierto: el disparador lo
  // permite). La parte del dueño en "Servicio"; "Cocina" queda libre a propósito para la
  // fila de ataque (ver PROBE_ROWS).
  const servicioId = await idOf(
    "select id from public.tip_areas where org_id = $1 and name = 'Servicio'",
    [org.orgId],
  );
  const cocinaId = await idOf("select id from public.tip_areas where org_id = $1 and name = 'Cocina'", [org.orgId]);
  await db.query(
    `insert into public.shift_tip_shares (org_id, branch_id, shift_id, position, area_id, area_name_snapshot,
                                          share_bps, membership_id, amount_cents)
     values ($1, $2, $3, 1, $4, 'Servicio', 7000, $5, 350)`,
    [org.orgId, org.branchId, shiftId, servicioId, org.membershipId],
  );
  // Reloj checador (Bloque 4, Tarea 1): solo lo escriben las funciones (aquí, el
  // administrador). Una persona enlazada a la cuenta del dueño, su entrada, las reglas de
  // la sucursal y un fallo de PIN de checada. La sucursal libre queda sin reglas a
  // propósito para la fila de ataque de attendance_settings (ver PROBE_ROWS).
  const staffId = await idOf(
    `insert into public.staff_members (org_id, branch_id, name, role_title, clock_pin_hash, membership_id, created_by)
     values ($1, $2, 'Ana', 'Mesera', $3, $4, $4) returning id`,
    [org.orgId, org.branchId, `hash-de-checada-${randomUUID()}`, org.membershipId],
  );
  const entryId = await idOf(
    `insert into public.time_entries (org_id, branch_id, staff_id, kind, occurred_at, photo_status, source, request_id)
     values ($1, $2, $3, 'in', now(), 'none', 'pin', $4) returning id`,
    [org.orgId, org.branchId, staffId, randomUUID()],
  );
  // Y su corrección (Tarea 2): otra fila que apunta a la original, con quien corrigió y quien
  // autorizó.
  await db.query(
    `insert into public.time_entries (org_id, branch_id, staff_id, kind, occurred_at, photo_status, source,
                                      corrects_entry_id, reason, corrected_by, authorized_by, request_id)
     values ($1, $2, $3, 'in', now() - interval '5 minutes', 'none', 'correction', $4, 'Hora real', $5, $5, $6)`,
    [org.orgId, org.branchId, staffId, entryId, org.membershipId, randomUUID()],
  );
  await db.query("insert into public.attendance_settings (org_id, branch_id) values ($1, $2)", [
    org.orgId,
    org.branchId,
  ]);
  await db.query("insert into public.clock_pin_failures (org_id, branch_id) values ($1, $2)", [
    org.orgId,
    org.branchId,
  ]);
  // Horario (Tarea 4): solo lo escriben las funciones (aquí, el administrador). Una semana
  // con el turno del lunes de la persona sembrada; el martes queda libre a propósito para la
  // fila de ataque de shift_schedule_slots (ver PROBE_ROWS).
  const weekId = await idOf(
    `insert into public.shift_schedule_weeks (org_id, branch_id, week_start)
     values ($1, $2, $3) returning id`,
    [org.orgId, org.branchId, SEEDED_WEEK_START],
  );
  await db.query(
    `insert into public.shift_schedule_slots (org_id, branch_id, week_id, staff_id, work_date, starts_at, ends_at)
     values ($1, $2, $3, $4, $5, '09:00', '17:00')`,
    [org.orgId, org.branchId, weekId, staffId, SEEDED_WEEK_START],
  );
  // Dispositivos (0037): solo los crea el servidor (aquí, el administrador). Un equipo
  // vinculado a la sucursal del negocio por su dueño.
  await db.query("insert into public.devices (org_id, branch_id, name, linked_by) values ($1, $2, 'Caja 1', $3)", [
    org.orgId,
    org.branchId,
    org.membershipId,
  ]);
  // Impresión (0039): una fila por negocio; solo la escribe `set_print_config` (aquí, el
  // administrador). La lee cualquier miembro activo.
  await db.query("insert into public.print_settings (org_id, width_mm, header, footer) values ($1, 58, 'Ticket', 'Gracias')", [
    org.orgId,
  ]);
  // Cocina (0041): una fila por negocio; solo la escribe `set_kitchen_mode` (aquí, el
  // administrador). La lee cualquier miembro activo.
  await db.query("insert into public.kitchen_settings (org_id, mode) values ($1, 'screen')", [org.orgId]);
  // Perfil del negocio (0046): una fila por negocio; solo la escribe `set_business_profile`
  // (aquí, el administrador). La lee cualquier miembro activo. Las rutas apuntan a la carpeta
  // del propio negocio en el bucket `business-logos` (ver "storage: logos del negocio").
  await db.query(
    `insert into public.business_profile (org_id, display_name, logo_path, logo_mono_path)
     values ($1, 'Marca', $2, $3)`,
    [org.orgId, `${org.orgId}/${randomUUID()}.webp`, `${org.orgId}/${randomUUID()}.png`],
  );
  // Rondas de cocina (0043): solo las escriben el gancho del envío y
  // `set_kitchen_round_status` (aquí, el administrador). La ronda 1 de la cuenta sembrada,
  // en preparación; la leen quienes tienen kitchen.manage u order.manage.
  await db.query(
    `insert into public.kitchen_rounds (order_id, round, org_id, branch_id, status, preparing_at, updated_by, version)
     values ($1, 1, $2, $3, 'preparing', now(), $4, 1)`,
    [orderId, org.orgId, org.branchId, org.membershipId],
  );
  // Inventario (0053): solo los leen dueño y gerente con correo (inventory.view). Dos insumos;
  // el costo, el historial, la receta, el consumo y el reemplazo usan "Nopales" y dejan "Sal"
  // libre a propósito para las filas de ataque (ver PROBE_ROWS). La porción usa el grupo
  // "Guisado" y deja "Complementos" libre.
  const nopalesId = await idOf(
    `insert into public.inventory_items (org_id, name, base_unit, purchase_label, purchase_factor, yield_bps)
     values ($1, 'Nopales', 'g', 'kg', 1000, 8000) returning id`,
    [org.orgId],
  );
  const salId = await idOf(
    `insert into public.inventory_items (org_id, name, base_unit, purchase_label, purchase_factor)
     values ($1, 'Sal', 'g', 'kg', 1000) returning id`,
    [org.orgId],
  );
  await db.query(
    "insert into public.inventory_costs (org_id, branch_id, item_id, last_cost_cc) values ($1, $2, $3, 320)",
    [org.orgId, org.branchId, nopalesId],
  );
  await db.query(
    `insert into public.inventory_price_log (org_id, branch_id, item_id, cost_cc, source, request_id, created_by)
     values ($1, $2, $3, 320, 'quote', $4, $5)`,
    [org.orgId, org.branchId, nopalesId, randomUUID(), org.membershipId],
  );
  await db.query(
    "insert into public.recipe_lines (org_id, product_id, item_id, qty_milli) values ($1, $2, $3, 90000)",
    [org.orgId, productId, nopalesId],
  );
  await db.query(
    "insert into public.modifier_consumption (org_id, modifier_id, item_id, qty_milli) values ($1, $2, $3, 45000)",
    [org.orgId, chorizoId, nopalesId],
  );
  await db.query(
    "insert into public.product_portion (org_id, product_id, group_id, factor_bps) values ($1, $2, $3, 15000)",
    [org.orgId, productId, guisadoId],
  );
  await db.query(
    `insert into public.modifier_product_override (org_id, product_id, modifier_id, item_id, qty_milli)
     values ($1, $2, $3, $4, 60000)`,
    [org.orgId, productId, chorizoId, nopalesId],
  );
  await db.query("insert into public.inventory_settings (org_id, target_cost_bps) values ($1, 3500)", [org.orgId]);
  await db.query(
    "insert into public.inventory_product_targets (org_id, product_id, target_cost_bps) values ($1, $2, 3000)",
    [org.orgId, productId],
  );
  // Existencias (0054): solo las escriben las funciones y el disparador de consumo (aquí, el
  // administrador). Una compra de "Nopales" con su movimiento, el interruptor de la sucursal y
  // una falla del disparador sobre la línea sembrada. Las lee inventory.view con correo.
  const purchaseId = await idOf(
    `insert into public.inventory_purchases (org_id, branch_id, supplier, total_cents, request_id, created_by)
     values ($1, $2, 'Central de abasto', 3200, $3, $4) returning id`,
    [org.orgId, org.branchId, randomUUID(), org.membershipId],
  );
  await db.query(
    `insert into public.inventory_movements (org_id, branch_id, item_id, kind, qty_delta_milli, unit_cost_cc, cost_cc,
                                             purchase_id, request_id, created_by)
     values ($1, $2, $3, 'purchase', 1000000, 320, 320000, $4, $5, $6)`,
    [org.orgId, org.branchId, nopalesId, purchaseId, randomUUID(), org.membershipId],
  );
  await db.query(
    "insert into public.inventory_branch_settings (org_id, branch_id, consume_enabled, updated_by) values ($1, $2, false, $3)",
    [org.orgId, org.branchId, org.membershipId],
  );
  await db.query(
    "insert into public.inventory_failures (org_id, branch_id, order_item_id, message) values ($1, $2, $3, 'sin costo')",
    [org.orgId, org.branchId, itemId],
  );
  // Impresión por estaciones (0057): la estación "Cocina" de cada sucursal la crea el
  // disparador de sucursales; el trabajo de la venta cobrada arriba, el gancho del envío (aún en
  // modalidad impresora). Aquí, además, una reimpresión y una falla del disparador (solo las
  // escriben las funciones y el gancho; aquí, el administrador).
  const stationId = await idOf(
    "select id from public.print_stations where org_id = $1 and branch_id = $2 and is_default",
    [org.orgId, org.branchId],
  );
  await db.query(
    `insert into public.print_jobs (org_id, branch_id, station_id, order_id, round, reprint, request_id, created_by)
     values ($1, $2, $3, $4, 1, true, $5, $6)`,
    [org.orgId, org.branchId, stationId, saleOrderId, randomUUID(), org.membershipId],
  );
  await db.query("insert into public.print_failures (org_id, order_id, round, message) values ($1, $2, 1, 'sin estación')", [
    org.orgId,
    orderId,
  ]);
  // Clientes y sellos (0058): solo los escriben las funciones y los disparadores (aquí, el
  // administrador); los lee customer.manage con correo. Un cliente con su `earn` de la venta
  // cobrada, el programa con un objetivo "earn" (la quesadilla), y una falla de acumulación.
  // El programa es uno por negocio (llave única en org_id): su inserción la frena el privilegio.
  const customerId = await idOf(
    `insert into public.customers (org_id, phone_e164, display_name, consent_at, consent_notice_version, consent_by, created_by)
     values ($1, '+529981234567', 'Ana', now(), '2026-11-30', $2, $2) returning id`,
    [org.orgId, org.membershipId],
  );
  await db.query(
    "insert into public.loyalty_ledger (org_id, customer_id, kind, delta, order_id) values ($1, $2, 'earn', 1, $3)",
    [org.orgId, customerId, saleOrderId],
  );
  const programId = await idOf("insert into public.loyalty_programs (org_id, active) values ($1, true) returning id", [
    org.orgId,
  ]);
  await db.query(
    "insert into public.loyalty_targets (org_id, program_id, role, product_id) values ($1, $2, 'earn', $3)",
    [org.orgId, programId, productId],
  );
  await db.query(
    "insert into public.loyalty_failures (org_id, stage, order_id, message) values ($1, 'earn', $2, 'programa roto')",
    [org.orgId, saleOrderId],
  );
  seeded.set(org.orgId, {
    customerId,
    programId,
    stationId,
    chorizoId,
    salId,
    productId,
    guisadoId,
    complementosId,
    rojaId,
    promotionId,
    orderId,
    shiftId,
    membershipId: org.membershipId,
    freeBranchId,
    saleOrderId,
    probeRefundTax,
    cocinaId,
    staffId,
    weekId,
  });
}

/** Ids sembrados por negocio, para armar filas de ataque válidas (ver PROBE_ROWS). */
const seeded = new Map<
  string,
  {
    customerId: string;
    programId: string;
    stationId: string;
    chorizoId: string;
    salId: string;
    productId: string;
    guisadoId: string;
    complementosId: string;
    rojaId: string;
    promotionId: string;
    orderId: string;
    shiftId: string;
    membershipId: string;
    freeBranchId: string;
    saleOrderId: string;
    probeRefundTax: number;
    cocinaId: string;
    staffId: string;
    weekId: string;
  }
>();
const seededOf = (orgId: string) => {
  const s = seeded.get(orgId);
  if (!s) throw new Error(`el negocio ${orgId} no se sembró (seedOrgData)`);
  return s;
};

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Aislamiento A ${run}`);
  b = await createOrgWithOwner(`Aislamiento B ${run}`);
  outsider = await createUser("outsider");
  inactive = await createUser("inactive");
  spare = await createUser("spare");
  dual = await createUser("dual");
  await db.query(
    `insert into public.memberships (org_id, user_id, role, display_name)
     values ($1, $3, 'owner', 'Dueña en A'), ($2, $3, 'waiter', 'Mesera en B')`,
    [a.orgId, b.orgId, dual.userId],
  );
  await db.query(
    `insert into public.memberships (org_id, user_id, role, display_name, active)
     values ($1, $2, 'owner', 'Dueño desactivado', false)`,
    [a.orgId, inactive.userId],
  );
  await seedOrgData(a);
  await seedOrgData(b);
}, 60_000);

afterAll(async () => {
  try {
    await cleanup(
      [a, b].filter(Boolean).map((o) => o.orgId),
      [a, b, outsider, inactive, spare, dual].filter(Boolean).map((u) => u.userId),
    );
  } finally {
    await db?.end();
  }
}, 60_000);

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;
interface ApiResult {
  data: Row[] | null;
  error: { code?: string; message: string } | null;
  /** Filas afectadas, cuando la consulta se hizo con `{ count: "exact" }`. */
  count: number | null;
}

/** Ejecuta una consulta de supabase-js y la reduce a `{ data, error, count }`. */
async function api(
  builder: PromiseLike<{ data: unknown; error: unknown; count?: number | null }>,
): Promise<ApiResult> {
  const { data, error, count } = await builder;
  return {
    data: data as Row[] | null,
    error: error as ApiResult["error"],
    count: count ?? null,
  };
}

const COUNT = { count: "exact" } as const;

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Filas completas (todas las columnas) de un negocio en una tabla, vistas por el administrador. */
async function snapshot(t: OrgTable, orgId: string): Promise<Row[]> {
  const { rows } = await db.query<{ rows: Row[] }>(
    `select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text), '[]'::jsonb) as rows
       from public.${ident(t.name)} x
      where x.${ident(t.orgCol)} = $1`,
    [orgId],
  );
  return rows[0].rows;
}

/** Cuántas filas de TODA la tabla coinciden con `probe` en todas sus columnas. */
async function countMatching(t: OrgTable, probe: Row): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from public.${ident(t.name)} x where to_jsonb(x) @> $1::jsonb`,
    [JSON.stringify(probe)],
  );
  return rows[0].n;
}

/**
 * Escritura (hecha con COUNT) denegada: 42501 (privilegio o política) o, sin
 * error, 0 filas afectadas. Cualquier otro error significa que el ataque estaba
 * mal formado y no probó nada: también falla.
 */
function expectDenied(res: ApiResult, what: string): void {
  if (res.error) {
    expect(res.error.code, `${what}: error inesperado "${res.error.message}"`).toBe("42501");
  } else {
    expect(res.count, `${what}: afectó filas`).toBe(0);
  }
}

/**
 * Ejecuta SQL directo como el atacante (su rol y los claims de su JWT) dentro de
 * la transacción abierta. Si la sentencia tiene éxito sus efectos quedan visibles
 * para que el llamador los inspeccione antes de revertir la transacción.
 */
async function sqlAs(attacker: Attacker, sql: string, params: unknown[] = []) {
  const role = attacker.kind === "anon" ? "anon" : "authenticated";
  const claims = attacker.kind === "anon" ? { role } : { sub: attacker.userId!(), role };
  await db.query("savepoint attack");
  await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
  await db.query(`set local role ${role}`);
  try {
    const { rowCount } = await db.query(sql, params);
    await db.query("reset role");
    return { code: undefined, rowCount };
  } catch (e) {
    await db.query("rollback to savepoint attack");
    await db.query("reset role");
    return { code: (e as { code?: string }).code ?? "desconocido", rowCount: null };
  }
}

/** Columnas con las que se intenta un update: las concedidas, o una cualquiera si no hay. */
function updateTargets(t: OrgTable): Column[] {
  const granted = t.columns.filter((c) => c.upd);
  // Sin columnas concedidas se intenta de todos modos: debe negarlo el privilegio.
  return granted.length > 0
    ? granted
    : [t.columns.find((c) => c.name !== t.orgCol) ?? t.columns[0]];
}

/** Un valor válido para la columna y distinto del actual, para que un cambio real se note. */
function differentValue(col: Column, current: unknown): unknown {
  if (col.enumLabels) return col.enumLabels.find((label) => label !== current);
  switch (col.type) {
    case "boolean":
      return !current;
    case "text":
    case "character varying":
      return `aislamiento-${randomUUID()}`;
    case "uuid":
      return randomUUID();
    case "smallint":
    case "integer":
    case "bigint":
    case "numeric":
      return Number(current ?? 0) + 1;
    case "time without time zone":
      return "10:00:00";
    case "smallint[]":
      return [1];
    case "timestamp with time zone":
    case "timestamp without time zone":
    case "date":
      return "2001-01-01";
    case "jsonb":
    case "json":
      return { aislamiento: randomUUID() };
    default:
      throw new Error(
        `differentValue no sabe generar un valor de tipo "${col.type}" (columna ${col.name}). Extiéndela.`,
      );
  }
}

/**
 * Fila VÁLIDA para intentar insertar en el negocio `orgId`: si la política
 * faltara, la inserción tendría éxito (no chocaría con otra restricción).
 * Por omisión se clona una fila existente del negocio quitando su llave
 * autogenerada; las tablas donde eso chocaría con una unicidad van aquí.
 */
const PROBE_ROWS: Record<string, (orgId: string) => Row> = {
  memberships: (orgId) => ({
    org_id: orgId,
    user_id: spare.userId,
    role: "manager",
    display_name: "Intruso",
    active: true,
  }),
  // Mesa nueva en la sucursal del negocio (su nombre no choca con la sembrada "Mesa 1"):
  // si faltara la política de inserción, esta fila entraría.
  dining_tables: (orgId) => ({
    org_id: orgId,
    branch_id: orgId === a.orgId ? a.branchId : b.branchId,
    name: "Mesa ataque",
    sort_order: 9,
    active: true,
  }),
  // Área de propinas nueva (el nombre no choca con "Servicio" ni "Cocina" sembradas):
  // si faltara la política/privilegio de inserción, esta fila entraría.
  tip_areas: (orgId) => ({ org_id: orgId, name: "Área ataque", share_bps: 0, sort_order: 9, active: true }),
  // Solo cabe un descuento por cuenta (índice único): clonar el sembrado chocaría. Esta
  // fila es una promoción quitada a mano de la cuenta sembrada, que la siembra deja libre:
  // si faltara la política o el privilegio de inserción, entraría.
  order_adjustments: (orgId) => ({
    org_id: orgId,
    order_id: seededOf(orgId).orderId,
    kind: "promotion_removed",
    promotion_id: seededOf(orgId).promotionId,
    name_snapshot: "3x2 en quesadillas",
    amount_cents: 0,
    reason: "Ataque",
    created_by: seededOf(orgId).membershipId,
  }),
  // Un pago por posición en cada cobro (clave única): clonar el sembrado chocaría. Este es
  // el segundo pago de la cuenta sembrada (abierta): si faltara la política, entraría.
  payments: (orgId) => ({
    org_id: orgId,
    branch_id: orgId === a.orgId ? a.branchId : b.branchId,
    shift_id: seededOf(orgId).shiftId,
    order_id: seededOf(orgId).orderId,
    position: 2,
    method: "card",
    amount_cents: 400,
    tip_cents: 0,
    received_cents: null,
    change_cents: 0,
    reference: "Ataque",
    created_by: seededOf(orgId).membershipId,
  }),
  // Un identificador por reembolso y una posición por venta (claves únicas): clonar el
  // sembrado chocaría. Este es el segundo reembolso de la venta sembrada (ya reembolsados
  // 1000): 500 con el impuesto proporcional que la base exige.
  refunds: (orgId) => ({
    org_id: orgId,
    branch_id: orgId === a.orgId ? a.branchId : b.branchId,
    shift_id: seededOf(orgId).shiftId,
    order_id: seededOf(orgId).saleOrderId,
    position: 2,
    method: "card",
    amount_cents: 500,
    tip_cents: 0,
    tax_cents: seededOf(orgId).probeRefundTax,
    reason: "Ataque",
    request_id: randomUUID(),
    created_by: seededOf(orgId).membershipId,
  }),
  // Una posición por turno y un empleado (o ninguno) por área (claves únicas): clonar la
  // sembrada chocaría. Esta es la fila sin empleado de "Cocina" en el turno sembrado (abierto).
  shift_tip_shares: (orgId) => ({
    org_id: orgId,
    branch_id: orgId === a.orgId ? a.branchId : b.branchId,
    shift_id: seededOf(orgId).shiftId,
    position: 2,
    area_id: seededOf(orgId).cocinaId,
    area_name_snapshot: "Cocina",
    share_bps: 3000,
    membership_id: null,
    amount_cents: 150,
  }),
  // Un contador por sucursal (llave primaria): este es el de la sucursal libre, que nace en 1.
  folio_counters: (orgId) => ({ org_id: orgId, branch_id: seededOf(orgId).freeBranchId, last_folio: 1 }),
  // Reloj checador (Bloque 4): el PIN de checada y el `request_id` son únicos por negocio y
  // las reglas, una fila por sucursal; clonar las sembradas chocaría. Persona nueva sin
  // cuenta, otra entrada de la persona sembrada y las reglas de la sucursal libre.
  staff_members: (orgId) => ({
    org_id: orgId,
    branch_id: orgId === a.orgId ? a.branchId : b.branchId,
    name: "Persona ataque",
    role_title: null,
    clock_pin_hash: `hash-de-ataque-${randomUUID()}`,
    membership_id: null,
    active: true,
  }),
  time_entries: (orgId) => ({
    org_id: orgId,
    branch_id: orgId === a.orgId ? a.branchId : b.branchId,
    staff_id: seededOf(orgId).staffId,
    kind: "out",
    occurred_at: new Date().toISOString(),
    photo_status: "none",
    source: "pin",
    request_id: randomUUID(),
  }),
  attendance_settings: (orgId) => ({ org_id: orgId, branch_id: seededOf(orgId).freeBranchId }),
  // Horario (Tarea 4): una semana por inicio y sin encimarse por sucursal, un turno por
  // persona y día. Una semana en la sucursal libre y el turno del martes de la sembrada.
  shift_schedule_weeks: (orgId) => ({
    org_id: orgId,
    branch_id: seededOf(orgId).freeBranchId,
    week_start: SEEDED_WEEK_START,
  }),
  shift_schedule_slots: (orgId) => ({
    org_id: orgId,
    branch_id: orgId === a.orgId ? a.branchId : b.branchId,
    week_id: seededOf(orgId).weekId,
    staff_id: seededOf(orgId).staffId,
    work_date: "2026-11-17",
    starts_at: "09:00:00",
    ends_at: "17:00:00",
    is_rest: false,
  }),
  // Rondas de cocina (0043): una por cuenta y ronda (llave primaria); clonar la sembrada
  // chocaría. Esta es otra ronda de la cuenta sembrada, en su sucursal.
  kitchen_rounds: (orgId) => ({
    order_id: seededOf(orgId).orderId,
    round: 9,
    org_id: orgId,
    branch_id: orgId === a.orgId ? a.branchId : b.branchId,
    status: "new",
  }),
  // Impresión (0057): una sola estación por omisión y un nombre por sucursal; un trabajo por
  // (cuenta, ronda, estación) y un request_id por negocio. Clonar lo sembrado chocaría: estas
  // son otra estación ("Barra") y otra reimpresión de la venta sembrada.
  print_stations: (orgId) => ({
    org_id: orgId,
    branch_id: orgId === a.orgId ? a.branchId : b.branchId,
    name: "Barra",
    kind: "printer",
    is_default: false,
    active: true,
  }),
  print_jobs: (orgId) => ({
    org_id: orgId,
    branch_id: orgId === a.orgId ? a.branchId : b.branchId,
    station_id: seededOf(orgId).stationId,
    kind: "comanda",
    order_id: seededOf(orgId).saleOrderId,
    round: 1,
    reprint: true,
    request_id: randomUUID(),
    status: "pending",
  }),
  // Inventario (0053): llaves primarias en las columnas de referencia (y request_id único en el
  // historial); clonar la fila sembrada chocaría. Estas usan el insumo libre "Sal" y el grupo
  // libre "Complementos".
  inventory_costs: (orgId) => ({
    org_id: orgId,
    branch_id: orgId === a.orgId ? a.branchId : b.branchId,
    item_id: seededOf(orgId).salId,
    last_cost_cc: 80,
  }),
  inventory_price_log: (orgId) => ({
    org_id: orgId,
    branch_id: orgId === a.orgId ? a.branchId : b.branchId,
    item_id: seededOf(orgId).salId,
    cost_cc: 80,
    source: "quote",
    request_id: randomUUID(),
    created_by: seededOf(orgId).membershipId,
  }),
  recipe_lines: (orgId) => ({
    org_id: orgId,
    product_id: seededOf(orgId).productId,
    item_id: seededOf(orgId).salId,
    qty_milli: 2000,
    applies_to: "all",
  }),
  modifier_consumption: (orgId) => ({
    org_id: orgId,
    modifier_id: seededOf(orgId).chorizoId,
    item_id: seededOf(orgId).salId,
    qty_milli: 400,
  }),
  product_portion: (orgId) => ({
    org_id: orgId,
    product_id: seededOf(orgId).productId,
    group_id: seededOf(orgId).complementosId,
    factor_bps: 10000,
  }),
  modifier_product_override: (orgId) => ({
    org_id: orgId,
    product_id: seededOf(orgId).productId,
    modifier_id: seededOf(orgId).chorizoId,
    item_id: seededOf(orgId).salId,
    qty_milli: 500,
  }),
  // Clientes y sellos (0058): teléfono único por negocio, un objetivo por (programa, papel,
  // producto, categoría) y un ajuste por request_id; clonar lo sembrado chocaría. Otro cliente,
  // el objetivo "reward" de la quesadilla y un ajuste nuevo del cliente sembrado.
  customers: (orgId) => ({
    org_id: orgId,
    phone_e164: "+529987654321",
    display_name: "Intruso",
    consent_at: new Date().toISOString(),
    consent_notice_version: "2026-11-30",
    consent_by: seededOf(orgId).membershipId,
    created_by: seededOf(orgId).membershipId,
  }),
  loyalty_targets: (orgId) => ({
    org_id: orgId,
    program_id: seededOf(orgId).programId,
    role: "reward",
    product_id: seededOf(orgId).productId,
  }),
  loyalty_ledger: (orgId) => ({
    org_id: orgId,
    customer_id: seededOf(orgId).customerId,
    kind: "adjust",
    delta: 5,
    reason: "Ataque",
    request_id: randomUUID(),
    created_by: seededOf(orgId).membershipId,
  }),
  // cashier no tiene permisos sembrados: la fila no existe todavía.
  role_permissions: (orgId) => ({ org_id: orgId, role: "cashier", permission_key: "sale.cancel" }),
  // Las dos tablas de ligadura tienen la llave primaria en sus columnas de referencia:
  // clonar una fila chocaría con ella. Estas filas usan lo que la siembra deja libre
  // (el grupo "Complementos" sin ligar y la sección "Roja" sin precio).
  product_modifier_groups: (orgId) => ({
    org_id: orgId,
    product_id: seededOf(orgId).productId,
    group_id: seededOf(orgId).complementosId,
    sort_order: 2,
  }),
  section_prices: (orgId) => ({
    org_id: orgId,
    product_id: seededOf(orgId).productId,
    group_id: seededOf(orgId).guisadoId,
    section_id: seededOf(orgId).rojaId,
    price_cents: 5000,
  }),
  // La llave única (promoción, producto, sección) hace que clonar el objetivo sembrado
  // choque: este apunta el mismo producto a la sección libre "Roja".
  promotion_targets: (orgId) => ({
    org_id: orgId,
    promotion_id: seededOf(orgId).promotionId,
    product_id: seededOf(orgId).productId,
    section_id: seededOf(orgId).rojaId,
  }),
};

/**
 * Las sentencias SIN WHERE alcanzan también las filas del propio negocio del
 * atacante, que él sí puede escribir. En el catálogo esas filas tienen
 * restricciones de integridad (productos que apuntan a categorías e impuestos,
 * "exento" con tasa 0, rutas de imagen del negocio, opciones cuya sección debe
 * ser de su grupo, grupos con `min_select <= max_select`, grupos y secciones en
 * uso) y el valor genérico del ataque las violaría con un error 23xxx antes de
 * llegar a evaluar el negocio atacado: el ataque no probaría nada. Dentro de la
 * transacción de la prueba (que se revierte) el administrador retira esas filas
 * propias para que la única defensa en juego sea el RLS/privilegio sobre el
 * negocio ajeno; el código de error esperado sigue siendo exactamente 42501.
 *
 * Por cada tabla atacada, las tablas del propio negocio del atacante que hay que
 * vaciar, en orden seguro para las claves foráneas (primero las que dependen de
 * otras). Una tabla que no aparece aquí no necesita limpieza: si una tabla nueva
 * la necesita, la prueba fallará con un 23xxx y habrá que agregarla.
 */
const ORDER_LINES = ["order_item_modifiers", "order_items"];
// Lo que cuelga de una cuenta: sus líneas, sus ajustes, sus pagos y sus reembolsos (que
// apuntan además a membresías, turnos y sucursales).
const ORDER_CHILDREN = [...ORDER_LINES, "order_adjustments", "payments", "refunds"];
// Reloj checador (Bloque 4): las checadas y los turnos antes que las personas a las que
// apuntan; los turnos antes que sus semanas.
const CLOCK_TABLES = [
  "time_entries",
  "shift_schedule_slots",
  "shift_schedule_weeks",
  "staff_members",
  "attendance_settings",
  "clock_pin_failures",
];
// Inventario (0053): recetas, porciones, reemplazos y metas apuntan a productos, opciones y
// grupos (sin cascada); costos e historial apuntan a insumos, sucursales y membresías.
const PRODUCT_RECIPES = ["recipe_lines", "product_portion", "modifier_product_override", "inventory_product_targets"];
const OPTION_RECIPES = ["modifier_consumption", "modifier_product_override"];
// Existencias (0054): movimientos, compras, interruptor y fallas apuntan a sucursales,
// membresías, insumos y líneas de cuenta (sin cascada); los movimientos antes que las compras.
const INVENTORY_STOCK = ["inventory_failures", "inventory_movements", "inventory_purchases", "inventory_branch_settings"];
// Sellos (0058): el libro y las fallas apuntan a cuentas y reembolsos (sin cascada); van antes que
// ellos. Los clientes apuntan a membresías, y las cuentas a los clientes: van después de las cuentas.
const LOYALTY_ORDER_REFS = ["loyalty_ledger", "loyalty_failures"];
const OWN_ROW_CLEANUP: Record<string, string[]> = {
  // update de category_id/tax_id con un uuid al azar y delete de un producto con precio
  // (las líneas de cuenta guardan una clave restrictiva hacia el producto y la opción; los
  // objetivos del programa de sellos, hacia el producto y la categoría).
  products: [...ORDER_LINES, ...PRODUCT_RECIPES, "loyalty_targets", "products"],
  // update de image_path con un valor fuera de formato; delete de una categoría en uso.
  categories: [...ORDER_LINES, ...PRODUCT_RECIPES, "loyalty_targets", "products", "categories"],
  // update de rate_bps de un "exento"; delete de un impuesto en uso.
  taxes: [...ORDER_LINES, ...PRODUCT_RECIPES, "loyalty_targets", "products", "taxes"],
  // update de min/max_select (mínimo > máximo); delete de un grupo con secciones,
  // opciones o ligado a un producto.
  modifier_groups: [
    ...ORDER_LINES,
    "promotion_targets",
    "section_prices",
    "product_modifier_groups",
    "product_portion",
    ...OPTION_RECIPES,
    "modifiers",
    "modifier_sections",
    "modifier_groups",
  ],
  // delete de una sección con opciones o con precios.
  modifier_sections: [
    ...ORDER_LINES,
    "promotion_targets",
    "section_prices",
    ...OPTION_RECIPES,
    "modifiers",
    "modifier_sections",
  ],
  // update de kind/days_of_week/horario/vigencia con un valor que rompe sus checks (o
  // buy_qty sin pay_qty); delete de una promoción con objetivos.
  promotions: ["promotion_targets", "promotions"],
  // update de section_id con un uuid al azar (la sección debe existir y ser del grupo).
  modifiers: [...ORDER_LINES, ...OPTION_RECIPES, "modifiers"],
  // update de base_unit/kind con un valor fuera de su lista.
  inventory_items: [
    "inventory_movements",
    "inventory_price_log",
    "inventory_costs",
    "recipe_lines",
    "modifier_consumption",
    "modifier_product_override",
    "inventory_items",
  ],
  // delete de una sucursal o de una membresía que aparece en turnos, movimientos de
  // efectivo y cuentas del propio negocio (claves sin cascada: el historial no se pierde).
  // Desde el Bloque 4 también personas que checan, sus checadas, reglas y fallos de PIN.
  // Las rondas de cocina (0043) apuntan a la sucursal (sin cascada) y a la cuenta.
  branches: [
    "kitchen_rounds",
    ...INVENTORY_STOCK,
    ...LOYALTY_ORDER_REFS,
    ...ORDER_CHILDREN,
    "orders",
    "cash_movements",
    "shift_tip_shares",
    "shifts",
    "folio_counters",
    ...CLOCK_TABLES,
    "inventory_price_log",
    "inventory_costs",
  ],
  // Las correcciones de checadas (Tarea 2) guardan quién corrigió y quién autorizó; el
  // historial de precios (0053), quién cotizó.
  // Los clientes (0058) guardan quién los registró y quién tomó el consentimiento.
  memberships: [
    "kitchen_rounds",
    ...INVENTORY_STOCK,
    ...LOYALTY_ORDER_REFS,
    ...ORDER_CHILDREN,
    "orders",
    "customers",
    "cash_movements",
    "shift_tip_shares",
    "shifts",
    "time_entries",
    "inventory_price_log",
  ],
};

/**
 * Tablas de registro inmutable (disparador que prohíbe borrar incluso al servidor):
 * para vaciarlas aquí el administrador desactiva los disparadores solo durante ese
 * borrado, dentro de la transacción de la prueba. Se vuelve a `origin` antes de que
 * el atacante ejecute nada, así que la defensa que se prueba sigue intacta.
 */
const IMMUTABLE_TABLES = [
  "order_item_modifiers",
  "order_items",
  "order_adjustments",
  "payments",
  "refunds",
  "orders",
  "folio_counters",
  "cash_movements",
  "shift_tip_shares",
  "shifts",
  ...CLOCK_TABLES,
  "inventory_price_log",
  "inventory_movements",
  "inventory_purchases",
  "loyalty_ledger",
  "customers",
];

async function clearOwnConstrainedRows(t: OrgTable, attacker: Attacker): Promise<void> {
  const tables = OWN_ROW_CLEANUP[t.name];
  if (!attacker.home || !tables) return;
  const home = attacker.home();
  // Vaciar el negocio propio solo es inocuo si NO es el atacado: si lo fuera, el
  // ataque probaría contra un negocio ya vacío y la limpieza taparía el resultado.
  expect(home, "el negocio propio del atacante no puede ser el atacado").not.toBe(attacker.target());
  for (const name of tables) {
    const table = TABLES.find((x) => x.name === name);
    expect(table, `OWN_ROW_CLEANUP.${t.name} nombra una tabla desconocida: ${name}`).toBeDefined();
    const immutable = IMMUTABLE_TABLES.includes(name);
    if (immutable) await db.query("set local session_replication_role = replica");
    await db.query(`delete from public.${ident(name)} where org_id = $1`, [home]);
    if (immutable) await db.query("set local session_replication_role = origin");
    expect(await snapshot(table!, home), `${name} del negocio propio sigue con filas tras limpiarlo`).toEqual([]);
  }
}

function probeRow(t: OrgTable, orgId: string, sample: Row): Row {
  const custom = PROBE_ROWS[t.name];
  if (custom) return custom(orgId);
  const usable = t.columns.filter((c) => !c.generated && !(c.isPk && c.hasDefault));
  // Con columnas concedidas se ataca la política (RLS); sin ninguna, el privilegio.
  const granted = usable.filter((c) => c.ins);
  const row: Row = {};
  for (const c of granted.length > 0 ? granted : usable) row[c.name] = sample[c.name];
  if (t.orgCol in row) row[t.orgCol] = orgId;
  return row;
}

// ---------------------------------------------------------------------------
// Batería genérica: cada atacante contra cada tabla
// ---------------------------------------------------------------------------

interface Attacker {
  label: string;
  /**
   * member: tiene un negocio propio y ninguna relación con el atacado;
   * dual: además es miembro SIN permisos del negocio atacado (puede leer lo que
   *       lee un miembro raso, no puede escribir nada);
   * none: sesión válida sin acceso; anon: sin sesión.
   */
  kind: "member" | "dual" | "none" | "anon";
  client: () => SupabaseClient;
  /** Id del usuario de la sesión (no aplica a `anon`). */
  userId?: () => string;
  /** Negocio propio del atacante (`member` y `dual`). */
  home?: () => string;
  /** Negocio atacado. */
  target: () => string;
}

const ATTACKERS: Attacker[] = [
  {
    label: "dueño de A contra el negocio B",
    kind: "member",
    client: () => a.client,
    userId: () => a.userId,
    home: () => a.orgId,
    target: () => b.orgId,
  },
  {
    label: "dueño de B contra el negocio A",
    kind: "member",
    client: () => b.client,
    userId: () => b.userId,
    home: () => b.orgId,
    target: () => a.orgId,
  },
  {
    // Ser dueño en A no debe dar ningún poder en B, donde solo es mesero.
    label: "dueño de A y mesero de B contra el negocio B",
    kind: "dual",
    client: () => dual.client,
    userId: () => dual.userId,
    home: () => a.orgId,
    target: () => b.orgId,
  },
  {
    label: "usuario sin membresía contra el negocio A",
    kind: "none",
    client: () => outsider.client,
    userId: () => outsider.userId,
    target: () => a.orgId,
  },
  {
    label: "dueño desactivado de A contra el negocio A",
    kind: "none",
    client: () => inactive.client,
    userId: () => inactive.userId,
    target: () => a.orgId,
  },
  {
    label: "clave anónima (sin sesión) contra el negocio A",
    kind: "anon",
    client: () => anonClient(),
    target: () => a.orgId,
  },
];

/**
 * Tablas que un miembro raso (sin permisos finos) NO puede leer de su propio
 * negocio. Toda tabla que no esté aquí debe ser legible para él: una tabla nueva
 * obliga a decidirlo explícitamente. El catálogo (impuestos, categorías, productos,
 * grupos de opciones, secciones, opciones, ligaduras y precios por sección) es
 * legible por cualquier miembro activo: la caja lo necesita para vender.
 */
// Reloj checador (Bloque 4): personas, checadas y fallos de PIN de checada solo con
// `clock.view` (o `staff.manage` para personas); las reglas de asistencia las lee cualquier miembro.
// Dispositivos (0037): solo el dueño o gerente activo con correo.
// Inventario (0053): costos, recetas y metas solo con inventory.view y cuenta con correo.
const NOT_READABLE_BY_PLAIN_MEMBER = new Set([
  "access_log",
  "devices",
  "inventory_items",
  "inventory_costs",
  "inventory_price_log",
  "recipe_lines",
  "modifier_consumption",
  "product_portion",
  "modifier_product_override",
  "inventory_settings",
  "inventory_product_targets",
  // Existencias (0054): libro, compras, interruptor y fallas con inventory.view y correo.
  "inventory_movements",
  "inventory_purchases",
  "inventory_branch_settings",
  "inventory_failures",
  // Impresión (0057): las fallas del disparador solo con settings.manage (diagnóstico); trabajos
  // y estaciones los lee el mesero (order.manage).
  "print_failures",
  "pin_authorizations",
  "pin_authorize_failures",
  "staff_members",
  "time_entries",
  "clock_pin_failures",
  // Ventas y caja por permiso (0055): el miembro raso (mesero, solo `order.manage`) no lee
  // pagos, reembolsos, folios ni el reparto de propinas; cuentas, líneas y el turno abierto sí
  // (`rls_por_permiso.test.ts` lo cubre puesto por puesto).
  "payments",
  "refunds",
  "folio_counters",
  "shift_tip_shares",
  // Clientes y sellos (0058): solo customer.manage con correo (cajero y mesero no listan clientes).
  "customers",
  "loyalty_programs",
  "loyalty_targets",
  "loyalty_ledger",
  "loyalty_failures",
]);

describe("descubrimiento y datos de prueba", () => {
  it("el catálogo descubre las tablas por negocio, incluidas las del núcleo", () => {
    expect(TABLES.map((t) => t.name)).toEqual(
      expect.arrayContaining(["orgs", "branches", "memberships", "role_permissions", "access_log"]),
    );
  });

  it.each(TABLES)("$name: authenticated puede leer la columna del negocio", (t) => {
    // Sin ella la batería no podría comprobar de qué negocio es cada fila visible.
    expect(t.selectList.split(",")).toContain(t.orgCol);
  });

  it.each(TABLES)("$name: hay datos en ambos negocios (la batería no pasa en vacío)", async (t) => {
    expect((await snapshot(t, a.orgId)).length, `sin filas de A en ${t.name}`).toBeGreaterThan(0);
    expect((await snapshot(t, b.orgId)).length, `sin filas de B en ${t.name}`).toBeGreaterThan(0);
  });

  it.each(Object.keys(PROBE_ROWS))(
    "%s: la fila de ataque a medida es válida (entraría si faltara la política)",
    async (name) => {
      // Si la fila chocara con otra restricción, el ataque de inserción fallaría por
      // eso y no probaría la política. Se inserta como administrador, en una transacción
      // que se revierte, en el negocio B (el mismo que atacan los dueños de A).
      const t = TABLES.find((x) => x.name === name)!;
      const probe = probeRow(t, b.orgId, (await snapshot(t, b.orgId))[0]);
      const cols = Object.keys(probe);
      await db.query("begin");
      try {
        await db.query(
          `insert into public.${ident(name)} (${cols.map(ident).join(", ")})
           values (${cols.map((_, i) => `$${i + 1}`).join(", ")})`,
          cols.map((c) => probe[c]),
        );
      } finally {
        await db.query("rollback");
      }
    },
  );

  it("las sesiones son reales: cada cliente es el usuario que dice ser", async () => {
    for (const user of [a, b, outsider, inactive, dual]) {
      const { data, error } = await user.client.auth.getUser();
      expect(error).toBeNull();
      expect(data.user?.id).toBe(user.userId);
    }
  });
});

describe.each(ATTACKERS)("aislamiento: $label", (attacker) => {
  describe.each(TABLES)("tabla $name", (t) => {
    it("lectura: no ve ninguna fila del negocio atacado", async () => {
      const all = await api(attacker.client().from(t.name).select(t.selectList));
      const filtered = await api(
        attacker.client().from(t.name).select(t.selectList).eq(t.orgCol, attacker.target()),
      );
      if (attacker.kind === "anon") {
        for (const res of [all, filtered]) {
          expect(res.data).toBeNull();
          expect(res.error?.code).toBe("42501");
        }
        return;
      }
      expect(all.error, all.error?.message).toBeNull();
      expect(filtered.error, filtered.error?.message).toBeNull();
      if (attacker.kind === "dual") {
        // Miembro raso del negocio atacado: lee lo que lee cualquier miembro (todas
        // las filas, con las columnas concedidas) y nada de lo reservado.
        const visible = NOT_READABLE_BY_PLAIN_MEMBER.has(t.name)
          ? []
          : (await snapshot(t, attacker.target())).map((row) =>
              Object.fromEntries(t.selectList.split(",").map((c) => [c, row[c]])),
            );
        const key = (r: Row) => JSON.stringify(Object.entries(r).sort());
        expect(filtered.data!.map(key).sort()).toEqual(visible.map(key).sort());
        // Y sin filtro no aparece ningún tercer negocio.
        const orgs = new Set(all.data!.map((r) => r[t.orgCol]));
        orgs.delete(attacker.home!());
        orgs.delete(attacker.target());
        expect([...orgs]).toEqual([]);
        return;
      }
      expect(filtered.data).toEqual([]);
      if (attacker.kind === "member") {
        // Ve su negocio (la prueba no pasa por ver nada) y solo su negocio.
        expect(all.data!.length).toBeGreaterThan(0);
        expect([...new Set(all.data!.map((r) => r[t.orgCol]))]).toEqual([attacker.home!()]);
      } else {
        expect(all.data).toEqual([]);
      }
    });

    it("insert: no puede crear filas en el negocio atacado", async () => {
      const target = attacker.target();
      const before = await snapshot(t, target);
      const probe = probeRow(t, target, before[0]);
      const matchesBefore = await countMatching(t, probe);

      const res = await api(attacker.client().from(t.name).insert(probe));

      expect(res.data).toBeNull();
      expect(res.error?.code, `insert: "${res.error?.message}"`).toBe("42501");
      expect(await snapshot(t, target)).toEqual(before);
      expect(await countMatching(t, probe)).toBe(matchesBefore);
    });

    it("update: no puede modificar filas del negocio atacado", async () => {
      const target = attacker.target();
      const before = await snapshot(t, target);
      for (const col of updateTargets(t)) {
        const res = await api(
          attacker
            .client()
            .from(t.name)
            .update({ [col.name]: differentValue(col, before[0][col.name]) }, COUNT)
            .eq(t.orgCol, target),
        );
        expectDenied(res, `update ${t.name}.${col.name}`);
      }
      expect(await snapshot(t, target)).toEqual(before);
    });

    it("update sin WHERE (SQL directo): no toca el negocio atacado", async () => {
      const target = attacker.target();
      const before = await snapshot(t, target);
      await db.query("begin");
      try {
        await clearOwnConstrainedRows(t, attacker);
        for (const col of updateTargets(t)) {
          const res = await sqlAs(
            attacker,
            `update public.${ident(t.name)} set ${ident(col.name)} = $1`,
            [differentValue(col, before[0][col.name])],
          );
          if (res.code) expect(res.code, `update ${t.name}.${col.name}`).toBe("42501");
          expect(await snapshot(t, target), `update ${t.name}.${col.name}`).toEqual(before);
        }
      } finally {
        await db.query("rollback");
      }
    });

    it("delete: no puede borrar filas del negocio atacado", async () => {
      const target = attacker.target();
      const before = await snapshot(t, target);
      const res = await api(attacker.client().from(t.name).delete(COUNT).eq(t.orgCol, target));
      expectDenied(res, `delete ${t.name}`);
      expect(await snapshot(t, target)).toEqual(before);
    });

    it("delete sin WHERE (SQL directo): no toca el negocio atacado", async () => {
      const target = attacker.target();
      const before = await snapshot(t, target);
      await db.query("begin");
      try {
        await clearOwnConstrainedRows(t, attacker);
        const res = await sqlAs(attacker, `delete from public.${ident(t.name)}`);
        if (res.code) expect(res.code, `delete ${t.name}`).toBe("42501");
        expect(await snapshot(t, target)).toEqual(before);
      } finally {
        await db.query("rollback");
      }
    });

    it.skipIf(!attacker.home)(
      "update: no puede mudar sus propias filas al negocio atacado",
      async () => {
        const home = attacker.home!();
        const target = attacker.target();
        const beforeHome = await snapshot(t, home);
        const beforeTarget = await snapshot(t, target);
        const res = await api(
          attacker
            .client()
            .from(t.name)
            .update({ [t.orgCol]: target }, COUNT)
            .eq(t.orgCol, home),
        );
        expectDenied(res, `mudar ${t.name}`);
        expect(await snapshot(t, home)).toEqual(beforeHome);
        expect(await snapshot(t, target)).toEqual(beforeTarget);
      },
    );
  });
});

// ---------------------------------------------------------------------------
// Casos dirigidos
// ---------------------------------------------------------------------------

const membershipsTable = () => TABLES.find((t) => t.name === "memberships")!;

describe("control positivo: el dueño sí opera su propio negocio", () => {
  // Sin esto, una base que negara TODO pasaría la batería de arriba.
  it("crea, renombra y borra una sucursal propia por la API", async () => {
    const created = await api(
      a.client.from("branches").insert({ org_id: a.orgId, name: "Sucursal de control" }).select("id"),
    );
    expect(created.error, created.error?.message).toBeNull();
    const id = created.data![0].id;
    const renamed = await api(
      a.client.from("branches").update({ name: "Renombrada" }).eq("id", id).select("id,name"),
    );
    expect(renamed.data).toEqual([{ id, name: "Renombrada" }]);
    const removed = await api(a.client.from("branches").delete().eq("id", id).select("id"));
    expect(removed.data).toEqual([{ id }]);
  });

  it("administra empleados de su negocio", async () => {
    // Desde 0005 el alta de personal pasa por el servidor (el cliente no inserta
    // membresías; ver tests/db/last_owner.test.ts y pin_access.test.ts). Aquí la
    // membresía la crea el servidor y el dueño, por la API, la edita y la da de baja.
    const { rows } = await db.query<{ id: string }>(
      `insert into public.memberships (org_id, user_id, role, display_name)
       values ($1, $2, 'waiter', 'Mesero') returning id`,
      [a.orgId, spare.userId],
    );
    const id = rows[0].id;
    try {
      const renamed = await api(
        a.client
          .from("memberships")
          .update({ display_name: "Mesero de control", role: "cashier", active: false })
          .eq("id", id)
          .select("id,display_name,role,active"),
      );
      expect(renamed.error, renamed.error?.message).toBeNull();
      expect(renamed.data).toEqual([
        { id, display_name: "Mesero de control", role: "cashier", active: false },
      ]);
      const removed = await api(a.client.from("memberships").delete().eq("id", id).select("id"));
      expect(removed.data).toEqual([{ id }]);
    } finally {
      await db.query("delete from public.memberships where id = $1", [id]);
    }
  });
});

describe("membresías entre negocios", () => {
  it("el dueño de A no puede modificar ni borrar la membresía del dueño de B", async () => {
    const t = membershipsTable();
    const before = await snapshot(t, b.orgId);
    for (const change of [{ role: "cashier" }, { active: false }, { display_name: "Tomado" }]) {
      const res = await api(
        a.client.from("memberships").update(change, COUNT).eq("id", b.membershipId),
      );
      expectDenied(res, `update ${JSON.stringify(change)}`);
    }
    const del = await api(a.client.from("memberships").delete(COUNT).eq("id", b.membershipId));
    expectDenied(del, "delete");
    expect(await snapshot(t, b.orgId)).toEqual(before);
  });

  it("el dueño de A no puede darse a sí mismo una membresía en B", async () => {
    const t = membershipsTable();
    const before = await snapshot(t, b.orgId);
    for (const role of ["owner", "manager", "cashier", "waiter"]) {
      const res = await api(
        a.client
          .from("memberships")
          .insert({ org_id: b.orgId, user_id: a.userId, role, display_name: "Infiltrado" }),
      );
      expect(res.data).toBeNull();
      expect(res.error?.code, role).toBe("42501");
    }
    expect(await snapshot(t, b.orgId)).toEqual(before);
  });

  it("un usuario sin membresía no puede darse una en ningún negocio", async () => {
    const res = await api(
      outsider.client
        .from("memberships")
        .insert({ org_id: a.orgId, user_id: outsider.userId, role: "owner", display_name: "Yo" }),
    );
    expect(res.error?.code).toBe("42501");
    const { rows } = await db.query("select 1 from public.memberships where user_id = $1", [
      outsider.userId,
    ]);
    expect(rows).toEqual([]);
  });

  it("dueño en A y mesero en B: no puede ascenderse ni tocar a nadie en B", async () => {
    const t = membershipsTable();
    const before = await snapshot(t, b.orgId);
    const own = await db.query<{ id: string }>(
      "select id from public.memberships where org_id = $1 and user_id = $2",
      [b.orgId, dual.userId],
    );
    for (const id of [own.rows[0].id, b.membershipId]) {
      for (const change of [{ role: "owner" }, { role: "manager" }, { active: false }, { display_name: "x" }]) {
        const res = await api(dual.client.from("memberships").update(change, COUNT).eq("id", id));
        expectDenied(res, `update ${JSON.stringify(change)}`);
      }
      const del = await api(dual.client.from("memberships").delete(COUNT).eq("id", id));
      expectDenied(del, "delete");
    }
    // Tampoco puede darle a su rol de B los permisos que le faltan.
    const grant = await api(
      dual.client
        .from("role_permissions")
        .insert({ org_id: b.orgId, role: "waiter", permission_key: "staff.manage" }),
    );
    expect(grant.error?.code).toBe("42501");
    expect(await snapshot(t, b.orgId)).toEqual(before);
    // El mesero de B solo conserva lo que le dio el negocio por defecto (0014).
    const { rows } = await db.query<{ permission_key: string }>(
      "select permission_key from public.role_permissions where org_id = $1 and role = 'waiter'",
      [b.orgId],
    );
    expect(rows).toEqual([{ permission_key: "order.manage" }]);
  });

  it("un miembro desactivado no puede reactivarse", async () => {
    const res = await api(
      inactive.client
        .from("memberships")
        .update({ active: true }, COUNT)
        .eq("user_id", inactive.userId),
    );
    expectDenied(res, "reactivarse");
    const { rows } = await db.query<{ active: boolean }>(
      "select active from public.memberships where user_id = $1",
      [inactive.userId],
    );
    expect(rows).toEqual([{ active: false }]);
  });
});

describe("funciones auxiliares por la API", () => {
  const rpc = async (client: SupabaseClient, fn: string, args?: Record<string, unknown>) => {
    const { data, error } = await client.rpc(fn, args);
    return { data: data as unknown, error };
  };

  it("responden solo por el negocio del usuario de la sesión", async () => {
    expect((await rpc(a.client, "auth_org_ids")).data).toEqual([a.orgId]);
    expect((await rpc(b.client, "auth_org_ids")).data).toEqual([b.orgId]);
    const perm = (client: SupabaseClient, org: string) =>
      rpc(client, "has_permission", { p_org: org, p_key: "settings.manage" });
    expect((await perm(a.client, a.orgId)).data).toBe(true);
    expect((await perm(a.client, b.orgId)).data).toBe(false);
    expect((await rpc(a.client, "is_org_owner", { p_org: a.orgId })).data).toBe(true);
    expect((await rpc(a.client, "is_org_owner", { p_org: b.orgId })).data).toBe(false);
  });

  it("dueño en A y mesero en B: los permisos no se contagian de un negocio a otro", async () => {
    const orgs = await rpc(dual.client, "auth_org_ids");
    expect((orgs.data as string[]).sort()).toEqual([a.orgId, b.orgId].sort());
    const { rows } = await db.query<{ key: string }>("select key from public.permissions");
    expect(rows.length).toBeGreaterThan(0);
    for (const { key } of rows) {
      const inA = await rpc(dual.client, "has_permission", { p_org: a.orgId, p_key: key });
      const inB = await rpc(dual.client, "has_permission", { p_org: b.orgId, p_key: key });
      expect(inA.data, `${key} en A`).toBe(true);
      // En B es mesero: solo tiene lo que el negocio le da a ese puesto por defecto.
      expect(inB.data, `${key} en B`).toBe(key === "order.manage");
    }
    expect((await rpc(dual.client, "is_org_owner", { p_org: a.orgId })).data).toBe(true);
    expect((await rpc(dual.client, "is_org_owner", { p_org: b.orgId })).data).toBe(false);
  });

  it("un usuario sin membresía o desactivado no pertenece a ningún negocio", async () => {
    for (const user of [outsider, inactive]) {
      const orgs = await rpc(user.client, "auth_org_ids");
      expect(orgs.error).toBeNull();
      expect(orgs.data).toEqual([]);
      for (const key of ["settings.manage", "staff.manage"]) {
        const perm = await rpc(user.client, "has_permission", { p_org: a.orgId, p_key: key });
        expect(perm.error).toBeNull();
        expect(perm.data).toBe(false);
      }
      const owner = await rpc(user.client, "is_org_owner", { p_org: a.orgId });
      expect(owner.error).toBeNull();
      expect(owner.data).toBe(false);
    }
  });

  it("la clave anónima no puede ejecutar ninguna", async () => {
    const anon = anonClient();
    const calls: [string, Record<string, unknown> | undefined][] = [
      ["auth_org_ids", undefined],
      ["has_permission", { p_org: a.orgId, p_key: "settings.manage" }],
      ["is_org_owner", { p_org: a.orgId }],
    ];
    // seed_role_permissions es una función de disparador que la API no expone;
    // que nadie pueda ejecutarla lo cubre la lista cerrada de privileges.test.ts.
    for (const [fn, args] of calls) {
      const res = await rpc(anon, fn, args);
      expect(res.data, fn).toBeNull();
      expect(res.error?.code, `${fn}: "${res.error?.message}"`).toBe("42501");
    }
  });
});

describe("reportes de ventas por la API (0048)", () => {
  // Rango que contiene la venta cobrada que siembra `seedOrgData` en cada negocio.
  const range = () => ({
    p_from: new Date(Date.now() - 86_400_000).toISOString(),
    p_to: new Date(Date.now() + 86_400_000).toISOString(),
  });
  const branchOf = (orgId: string) => (orgId === a.orgId ? a.branchId : b.branchId);
  const KINDS = ["summary", "daily", "methods", "products", "categories", "staff", "shifts", "refunds"];
  const calls = (org: string, branch: string): [string, Record<string, unknown>][] => [
    ...KINDS.map((kind): [string, Record<string, unknown>] => [
      "sales_report",
      { p_org: org, p_branch: branch, ...range(), p_kind: kind },
    ]),
    [
      "sales_orders_page",
      { p_org: org, p_branch: branch, ...range(), p_after_closed_at: null, p_after_id: null, p_limit: 1000 },
    ],
  ];

  it("control positivo: el dueño ve las ventas de su negocio, y solo las suyas", async () => {
    for (const org of [a, b]) {
      const summary = await org.client.rpc("sales_report", { p_org: org.orgId, p_branch: org.branchId, ...range(), p_kind: "summary" });
      expect(summary.error, summary.error?.message).toBeNull();
      expect((summary.data as { orders_count: number }).orders_count).toBe(1);
      const page = await org.client.rpc("sales_orders_page", calls(org.orgId, org.branchId).at(-1)![1]);
      expect(page.error, page.error?.message).toBeNull();
      const ids = (page.data as { rows: { order_id: string }[] }).rows.map((r) => r.order_id);
      expect(ids).toEqual([seededOf(org.orgId).saleOrderId]);
    }
  });

  it.each(ATTACKERS)("$label: no lee ningún reporte del negocio atacado", async (atk) => {
    const target = atk.target();
    for (const [fn, args] of calls(target, branchOf(target))) {
      const res = await atk.client().rpc(fn, args);
      expect(res.data, `${fn} ${String(args.p_kind ?? "")}`).toBeNull();
      expect(res.error?.code, `${fn} ${String(args.p_kind ?? "")}: "${res.error?.message}"`).toBe("42501");
      if (atk.kind !== "anon") expect(res.error?.message).toBe("forbidden");
    }
  });

  it.each(ATTACKERS.filter((x) => x.home))(
    "$label: tampoco con su propio negocio y la sucursal del atacado",
    async (atk) => {
      for (const [fn, args] of calls(atk.home!(), branchOf(atk.target()))) {
        const res = await atk.client().rpc(fn, args);
        expect(res.data, fn).toBeNull();
        expect(res.error?.message, fn).toBe("forbidden");
      }
    },
  );
});

describe("columnas del PIN por la API, incluso para el dueño", () => {
  const PIN_COLUMNS = ["pin_hash", "pin_locked_until", "pin_failed_attempts"];
  const KNOWN_HASH = `hash-conocido-${randomUUID()}`;

  beforeAll(async () => {
    await db.query("update public.memberships set pin_hash = $1, pin_length = 6 where id = $2", [
      KNOWN_HASH,
      a.membershipId,
    ]);
  });

  const pinState = async () =>
    (
      await db.query(
        `select id, pin_hash, pin_locked_until, pin_failed_attempts
           from public.memberships where org_id = $1 order by id`,
        [a.orgId],
      )
    ).rows;

  it("no se pueden leer", async () => {
    for (const select of ["*", ...PIN_COLUMNS, ...PIN_COLUMNS.map((c) => `id,${c}`)]) {
      const res = await api(a.client.from("memberships").select(select).eq("org_id", a.orgId));
      expect(res.data, select).toBeNull();
      expect(res.error?.code, select).toBe("42501");
    }
  });

  it("no se pueden adivinar filtrando ni ordenando por ellas", async () => {
    // Si filtrar por pin_hash estuviera permitido, serviría de oráculo para probar PINs.
    const byHash = await api(a.client.from("memberships").select("id").eq("pin_hash", KNOWN_HASH));
    expect(byHash.data).toBeNull();
    expect(byHash.error?.code).toBe("42501");
    const ordered = await api(a.client.from("memberships").select("id").order("pin_hash"));
    expect(ordered.data).toBeNull();
    expect(ordered.error?.code).toBe("42501");
  });

  it("no se pueden escribir", async () => {
    const before = await pinState();
    const changes: Row[] = [
      { pin_hash: "hash-del-atacante" },
      { pin_hash: null },
      { pin_locked_until: null },
      { pin_failed_attempts: 0 },
      { display_name: "Con PIN", pin_hash: "hash-del-atacante" },
    ];
    for (const change of changes) {
      const res = await api(
        a.client.from("memberships").update(change).eq("id", a.membershipId),
      );
      expect(res.data, JSON.stringify(change)).toBeNull();
      expect(res.error?.code, JSON.stringify(change)).toBe("42501");
    }
    const inserted = await api(
      a.client
        .from("memberships")
        .insert({
          org_id: a.orgId,
          user_id: spare.userId,
          role: "waiter",
          display_name: "Con PIN",
          pin_hash: "hash-del-atacante",
        }),
    );
    expect(inserted.data).toBeNull();
    expect(inserted.error?.code).toBe("42501");
    expect(await pinState()).toEqual(before);
  });
});

describe("storage: logos del negocio (bucket privado business-logos, 0046)", () => {
  const BUCKET = "business-logos";
  // Un archivo por negocio, subido por el servidor (clave de servicio) a su carpeta.
  const files = new Map<string, string>();
  const png = Buffer.from(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
      "1f15c4890000000d49444154789c6360f8cf00000301010018dd8db00000000049454e44ae426082",
    "hex",
  );
  const storageAdmin = adminClient;

  beforeAll(async () => {
    for (const org of [a, b]) {
      const path = `${org.orgId}/${randomUUID()}.png`;
      const up = await storageAdmin().storage.from(BUCKET).upload(path, png, { contentType: "image/png" });
      expect(up.error).toBeNull();
      files.set(org.orgId, path);
    }
  });

  afterAll(async () => {
    await storageAdmin().storage.from(BUCKET).remove([...files.values()]);
  });

  const exists = async (path: string) => (await storageAdmin().storage.from(BUCKET).download(path)).data !== null;

  it.each(ATTACKERS)("$label: no lee el logo del negocio atacado (salvo `dual`, que es miembro)", async (atk) => {
    const st = atk.client().storage.from(BUCKET);
    const path = files.get(atk.target())!;
    const dl = await st.download(path);
    const signed = await st.createSignedUrl(path, 60);
    const list = await st.list(atk.target());
    if (atk.kind === "dual") {
      // Mesero en B: como todo miembro activo, ve el logo de B (lo muestra la caja).
      expect(dl.error).toBeNull();
      expect(signed.error).toBeNull();
      return;
    }
    expect(dl.data).toBeNull();
    expect(signed.data).toBeNull();
    expect(list.data ?? []).toEqual([]);
  });

  it.each(ATTACKERS)("$label: no sube, reemplaza, mueve ni borra en la carpeta atacada", async (atk) => {
    const st = atk.client().storage.from(BUCKET);
    const path = files.get(atk.target())!;
    const fresh = `${atk.target()}/${randomUUID()}.png`;
    expect((await st.upload(fresh, png, { contentType: "image/png" })).error).not.toBeNull();
    expect(await exists(fresh)).toBe(false);
    expect((await st.upload(path, png, { contentType: "image/png", upsert: true })).error).not.toBeNull();
    expect((await st.move(path, `${atk.target()}/${randomUUID()}.png`)).error).not.toBeNull();
    const del = await st.remove([path]);
    expect(del.data ?? []).toHaveLength(0);
    expect(await exists(path)).toBe(true);
  });
});

describe("clave anónima: nada de nada", () => {
  it("no lee ninguna tabla de public, tampoco el catálogo de permisos", async () => {
    const { rows } = await db.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public'",
    );
    const anon = anonClient();
    for (const { tablename } of rows) {
      const res = await api(anon.from(tablename).select("*").limit(1));
      expect(res.data, tablename).toBeNull();
      expect(res.error?.code, `${tablename}: "${res.error?.message}"`).toBe("42501");
    }
  });
});
