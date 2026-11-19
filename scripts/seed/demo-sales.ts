/**
 * Ventas de demostración de Mary Kekas (solo Supabase LOCAL). Uso: `npm run seed:demo-ventas`
 * (antes, `npm run seed:marykekas`). NUNCA en producción: se niega a correr si la URL de Supabase
 * o la de la base no son de esta máquina.
 *
 * Genera varias semanas de ventas (6 por omisión, hasta ayer) con las funciones REALES de la base:
 * abrir turno, abrir cuenta, agregar productos (con su guisado y complementos), descuento, cobrar
 * (efectivo, tarjeta, transferencia y pago dividido, con propina), cancelar, reembolsar, entradas y
 * salidas de efectivo y cerrar turno contando casi lo esperado (con alguna diferencia pequeña). Un
 * turno por día. Las horas se fijan después, por día, con el rol dueño de la base dentro de UNA
 * transacción con los disparadores apagados solo en ella (el mismo método de `sales_reports.test.ts`).
 *
 * Idempotente por marca: cada turno cerrado lleva la nota `demo-ventas:YYYY-MM-DD`; un día con esa
 * marca no se vuelve a generar, así que correrlo dos veces no duplica nada. La marca se pone AL
 * FINAL, en la transacción que fija las horas: un día que falla a medias no queda marcado, su turno
 * se cierra con la nota `demo-ventas-fallido:YYYY-MM-DD` (nunca queda abierto) y el error lo dice.
 * Para empezar de nuevo, reinicia la base local (`npx supabase db reset`) y vuelve a sembrar.
 *
 * La base debe ser local también por la URL de Postgres (`SUPABASE_DB_URL`): se lee con
 * `pg-connection-string` y se rechaza `?host=`/`?hostaddr=`. Los reembolsos de una venta del mismo
 * día caen al menos 5 minutos después de su cobro.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { parse as parseConnectionString } from "pg-connection-string";
import { addDays, localDate, localMidnight } from "../../src/lib/reports/periods";
import { assertLocalSupabaseUrl, loadSeedEnv, type SeedEnv } from "./marykekas";
import * as D from "./marykekas.data";

export const DEMO_MARK = "demo-ventas:";
/** Nota del turno de un día que falló a medias (no cuenta como generado; la siguiente corrida lo rehace). */
export const DEMO_FAILED = "demo-ventas-fallido:";
const DEFAULT_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const LOCAL_DB_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/**
 * La URL de la base debe ser de ESTA máquina. Se lee con el mismo intérprete de `pg`
 * (`pg-connection-string`): `?host=` o `?hostaddr=` en la consulta cambian el servidor real aunque
 * la URL diga 127.0.0.1, así que se rechazan siempre; el anfitrión que resulta debe ser local.
 */
export function assertLocalDbUrl(dbUrl: string): void {
  const refuse = (why: string) =>
    new Error(`La base (SUPABASE_DB_URL) ${why}. El seed solo corre contra Supabase local.`);
  let query = "";
  let host: string | null = null;
  try {
    const q = dbUrl.indexOf("?");
    query = q >= 0 ? dbUrl.slice(q + 1) : "";
    host = parseConnectionString(dbUrl).host;
  } catch {
    throw refuse("no es una URL válida");
  }
  for (const key of new URLSearchParams(query).keys()) {
    if (["host", "hostaddr"].includes(key.toLowerCase())) throw refuse(`trae "${key}=" en la consulta`);
  }
  if (!/^postgres(ql)?:\/\//i.test(dbUrl) || !host || !LOCAL_DB_HOSTS.has(host.toLowerCase())) {
    throw refuse(`apunta a "${host ?? "?"}"`);
  }
}

/** Pasos de un día en los que una prueba puede simular una falla. */
export type DemoStep = "afterSales" | "afterClose";

type J = Record<string, unknown>;

export type DemoSummary = {
  orgId: string;
  daysCreated: number;
  daysSkipped: number;
  orders: number;
  cancelled: number;
  refunds: number;
  salesCents: number;
};

// ------------------------------------------------------------------ azar determinista

/** Generador pequeño y estable (mulberry32): el mismo día genera siempre las mismas ventas. */
function prng(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rand = () => number;
const int = (r: Rand, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
const pick = <T>(r: Rand, list: readonly T[]): T => list[Math.floor(r() * list.length)];
const chance = (r: Rand, p: number) => r() < p;
/** Favorece los primeros de la lista (los platillos de siempre se piden más). */
const skewed = <T>(r: Rand, list: readonly T[]): T => list[Math.floor(Math.pow(r(), 1.7) * list.length)];

/** Cuántas cuentas tiene un día: más en fin de semana, con un poco de crecimiento semana a semana. */
export function ordersForDay(date: string, weekIndex: number, r: Rand): number {
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay(); // 0 = domingo
  const base = dow === 5 || dow === 6 ? 17 : dow === 0 ? 14 : dow === 1 ? 7 : 10;
  return Math.max(3, Math.round(base * (1 + weekIndex * 0.03)) + int(r, -2, 3));
}

// ------------------------------------------------------------------ entorno

function readDotEnvLocal(): Record<string, string> {
  const file = path.resolve(process.cwd(), ".env.local");
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

function must<T>(r: { data: T | null; error: { message: string } | null }, what: string): T {
  if (r.error || r.data === null) throw new Error(`${what}: ${r.error?.message ?? "sin datos"}`);
  return r.data;
}

async function rpc<T = J>(client: SupabaseClient, fn: string, args: J): Promise<T> {
  const res = await client.rpc(fn, args);
  if (res.error) throw new Error(`${fn}: ${res.error.message}`);
  return res.data as T;
}

// ------------------------------------------------------------------ guion de un día

type Pay = { method: "cash" | "card" | "transfer"; amount_cents: number; tip_cents: number; received_cents: number | null; reference: null };

/** Cobros de una cuenta: una forma de pago o dividida, con propina en tarjeta y transferencia. */
export function planPayments(total: number, r: Rand): Pay[] {
  const tipFor = (amount: number) => (chance(r, 0.65) ? Math.round((amount * int(r, 8, 18)) / 100 / 100) * 100 : 0);
  const cash = (amount: number): Pay => ({
    method: "cash",
    amount_cents: amount,
    tip_cents: 0,
    received_cents: Math.ceil(amount / 5000) * 5000,
    reference: null,
  });
  const card = (amount: number): Pay => ({ method: "card", amount_cents: amount, tip_cents: tipFor(amount), received_cents: null, reference: null });
  const transfer = (amount: number): Pay => ({ method: "transfer", amount_cents: amount, tip_cents: tipFor(amount), received_cents: null, reference: null });
  const roll = r();
  if (total >= 6000 && roll < 0.15) {
    const first = Math.floor(total / 2 / 100) * 100;
    return [card(first), cash(total - first)];
  }
  if (roll < 0.5) return [cash(total)];
  if (roll < 0.9) return [card(total)];
  return [transfer(total)];
}

function minutesToInstant(date: string, tz: string, minutes: number): Date {
  return new Date(localMidnight(date, tz).getTime() + minutes * 60_000);
}

/** Último minuto del día en que puede caer un reembolso (21:45). */
const LAST_REFUND_MINUTE = 21 * 60 + 45;

/**
 * Minuto (local) del reembolso de `sale` hecho el día `date`: el sorteado, pero si la venta es del
 * mismo día, nunca antes de 5 minutos después de su cobro (y a lo más a las 21:45).
 */
export function refundMinute(drawn: number, sale: { date: string; closedAt: number }, date: string): number {
  if (sale.date !== date) return drawn;
  return Math.min(Math.max(drawn, sale.closedAt + 5), LAST_REFUND_MINUTE);
}

type Sold = { orderId: string; method: Pay["method"]; amount: number; date: string; closedAt: number };

type DayCtx = {
  admin: SupabaseClient;
  pg: Client;
  actors: SupabaseClient[];
  org: string;
  branch: string;
  tz: string;
  tables: string[];
  food: { id: string; name: string }[];
  drinks: { id: string; name: string }[];
  guisados: string[];
  complementos: string[];
  /** Solo pruebas: lanza en un paso del día para simular una falla a medias. */
  fault?: (date: string, step: DemoStep) => void;
};

async function orderState(c: DayCtx, orderId: string): Promise<{ version: number; total: number }> {
  const r = must(
    await c.admin.from("orders").select("version, total_cents").eq("id", orderId).single<{ version: number; total_cents: number }>(),
    "leer cuenta",
  );
  return { version: r.version, total: r.total_cents };
}

type DayResult = { orders: number; cancelled: number; refunds: number; salesCents: number; sold: Sold[] };

/**
 * Un día completo: turno, ventas, cancelaciones, reembolsos y corte. Devuelve cifras para el
 * resumen. La marca `demo-ventas:fecha` se pone SOLO al final, en la misma transacción que fija las
 * horas: un día a medias nunca queda marcado. Si algo falla, el turno se cierra con la nota
 * `demo-ventas-fallido:fecha` (no queda turno abierto que bloquee la caja) y se avisa claramente.
 */
async function runDay(c: DayCtx, date: string, weekIndex: number, carry: Sold[]): Promise<DayResult> {
  const owner = c.actors[0];
  const shift = (
    await rpc<{ shift_id: string }>(owner, "open_shift", { p_org: c.org, p_branch: c.branch, p_opening_cash_cents: 150000 })
  ).shift_id;
  try {
    return await runDayIn(c, date, weekIndex, carry, shift);
  } catch (e) {
    const why = e instanceof Error ? e.message : "error";
    let cleanup: string;
    try {
      await abandonShift(c, shift, date);
      cleanup = `Su turno quedó cerrado con la nota "${DEMO_FAILED}${date}" y el día NO se marcó como generado: la siguiente corrida lo rehace.`;
    } catch (inner) {
      cleanup = `No pude cerrar su turno (${shift}): ${inner instanceof Error ? inner.message : "error"}. Ciérralo desde la caja antes de volver a correr.`;
    }
    throw new Error(
      `El día ${date} falló a medias (${why}). ${cleanup} Las ventas que alcanzó a registrar siguen en la base con la hora real; para empezar limpio reinicia la base local (npx supabase db reset) y vuelve a sembrar.`,
    );
  }
}

/** Deja un turno de un día fallido cerrado y con la nota de fallido (cancela cuentas abiertas si hay). */
async function abandonShift(c: DayCtx, shift: string, date: string): Promise<void> {
  const owner = c.actors[0];
  const state = must(
    await c.admin.from("shifts").select("status").eq("id", shift).single<{ status: string }>(),
    "leer turno",
  );
  if (state.status === "open") {
    const pending = must(
      await c.admin.from("orders").select("id").eq("org_id", c.org).eq("branch_id", c.branch).eq("status", "open"),
      "cuentas abiertas",
    ) as { id: string }[];
    for (const o of pending) {
      await rpc(owner, "cancel_order", {
        p_org: c.org,
        p_order: o.id,
        p_expected_version: (await orderState(c, o.id)).version,
        p_reason: "Demostración fallida",
        p_authorization: null,
      });
    }
    const summary = await rpc<{ methods: Record<string, { expected_cents: number }> }>(owner, "get_shift_summary", {
      p_org: c.org,
      p_branch: c.branch,
      p_shift: shift,
    });
    const counted = (m: string) => Math.max(0, summary.methods[m].expected_cents);
    await rpc(owner, "close_shift", {
      p_org: c.org,
      p_branch: c.branch,
      p_shift: shift,
      p_counted_cash_cents: counted("cash"),
      p_counted_card_cents: counted("card"),
      p_counted_transfer_cents: counted("transfer"),
      p_note: `${DEMO_FAILED}${date}`,
      p_tip_members: [],
    });
  } else {
    await c.pg.query("begin");
    try {
      await c.pg.query("set local session_replication_role = replica");
      await c.pg.query("update public.shifts set note = $2 where id = $1", [shift, `${DEMO_FAILED}${date}`]);
      await c.pg.query("commit");
    } catch (e) {
      await c.pg.query("rollback");
      throw e;
    }
  }
}

async function runDayIn(c: DayCtx, date: string, weekIndex: number, carry: Sold[], shift: string): Promise<DayResult> {
  const r = prng(`${DEMO_MARK}${date}`);
  const owner = c.actors[0];
  const actor = () => pick(r, c.actors);
  const total = ordersForDay(date, weekIndex, r);

  // Horas de cobro: de 09:40 a 21:30, en orden (los folios y los instantes crecen juntos).
  const slots = Array.from({ length: total }, () => int(r, 9 * 60 + 40, 21 * 60 + 30)).sort((a, b) => a - b);
  const paid: { orderId: string; openedAt: number; closedAt: number }[] = [];
  const sold: Sold[] = [];
  let cancelled = 0;
  let salesCents = 0;
  const refundAt: { id: string; at: number }[] = [];

  for (let i = 0; i < total; i++) {
    const opener = actor();
    const dine = chance(r, 0.62);
    let table: string | null = dine ? pick(r, c.tables) : null;
    const open = async () =>
      rpc<{ order_id: string }>(opener, "open_order", {
        p_org: c.org,
        p_branch: c.branch,
        p_kind: table ? "dine_in" : "takeout",
        p_table: table,
        p_customer_name: !table && chance(r, 0.6) ? pick(r, ["Carlos", "Lupita", "Jorge", "Mariana", "Paco", "Sofía", "Rosa", "Memo"]) : null,
      });
    let orderId: string;
    try {
      orderId = (await open()).order_id;
    } catch {
      table = null; // la mesa estaba ocupada: se vuelve para llevar
      orderId = (await open()).order_id;
    }

    const lines = int(r, 1, 3);
    for (let l = 0; l < lines; l++) {
      const isFood = chance(r, 0.72);
      const product = isFood ? skewed(r, c.food) : pick(r, c.drinks);
      const modifiers: string[] = [];
      if (isFood) {
        modifiers.push(pick(r, c.guisados));
        if (chance(r, 0.25)) modifiers.push(pick(r, c.complementos));
      }
      await rpc(opener, "add_item", {
        p_org: c.org,
        p_order: orderId,
        p_expected_version: (await orderState(c, orderId)).version,
        p_product: product.id,
        p_qty: int(r, 1, chance(r, 0.2) ? 3 : 2),
        p_note: null,
        p_modifier_ids: modifiers,
      });
    }

    if (chance(r, 0.04)) {
      await rpc(opener, "cancel_order", {
        p_org: c.org,
        p_order: orderId,
        p_expected_version: (await orderState(c, orderId)).version,
        p_reason: "Se fue el cliente",
        p_authorization: null,
      });
      cancelled++;
      continue;
    }
    if (chance(r, 0.12)) {
      await rpc(owner, "apply_discount", {
        p_org: c.org,
        p_branch: c.branch,
        p_order: orderId,
        p_expected_version: (await orderState(c, orderId)).version,
        p_kind: "percent",
        p_value: pick(r, [500, 1000, 1500, 2000]),
        p_reason: pick(r, ["Cliente frecuente", "Cortesía de la casa", "Pedido grande"]),
        p_authorization: null,
      });
    }

    const state = await orderState(c, orderId);
    const payments = planPayments(state.total, r);
    await rpc(actor(), "pay_order", {
      p_org: c.org,
      p_branch: c.branch,
      p_order: orderId,
      p_expected_version: state.version,
      p_payments: payments,
      p_request_id: randomUUID(),
    });
    salesCents += state.total;
    const at = slots[i];
    paid.push({ orderId, openedAt: at - int(r, 8, 35), closedAt: at });
    if (payments.length === 1) {
      sold.push({ orderId, method: payments[0].method, amount: payments[0].amount_cents, date, closedAt: at });
    }
  }

  // Reembolsos: de una venta de hoy o, a veces, de un día anterior.
  let refunds = 0;
  const wanted = chance(r, 0.35) ? int(r, 1, 2) : 0;
  for (let k = 0; k < wanted; k++) {
    const pool = chance(r, 0.35) && carry.length ? carry : sold;
    if (pool.length === 0) continue;
    const target = pool.splice(int(r, 0, pool.length - 1), 1)[0];
    const amount = Math.max(100, Math.floor((target.amount * int(r, 25, 100)) / 100 / 100) * 100);
    const id = (
      await rpc<{ refund_id: string }>(owner, "refund_order", {
        p_org: c.org,
        p_branch: c.branch,
        p_order: target.orderId,
        p_amount_cents: Math.min(amount, target.amount),
        p_tip_cents: 0,
        p_method: target.method,
        p_reason: pick(r, ["Cliente inconforme", "Producto equivocado", "Cobro duplicado", "Tardó demasiado"]),
        p_request_id: randomUUID(),
      })
    ).refund_id;
    // Nunca antes de la venta: si es de hoy, al menos 5 minutos después de su cobro.
    refundAt.push({ id, at: refundMinute(int(r, 14 * 60, LAST_REFUND_MINUTE), target, date) });
    refunds++;
  }

  // Movimientos de efectivo.
  let movement: string | null = null;
  if (chance(r, 0.4)) {
    movement = (
      await rpc<{ movement_id: string }>(owner, "add_cash_movement", {
        p_org: c.org,
        p_shift: shift,
        p_kind: chance(r, 0.5) ? "in" : "out",
        p_amount_cents: pick(r, [20000, 30000, 50000]),
        p_reason: pick(r, ["Cambio", "Pago a proveedor", "Compra de hielo"]),
      })
    ).movement_id;
  }

  c.fault?.(date, "afterSales");

  // Corte: casi siempre cuadra; algunos días el efectivo sobra o falta un poco. Sin la marca todavía.
  const summary = await rpc<{ methods: Record<string, { expected_cents: number }> }>(owner, "get_shift_summary", {
    p_org: c.org,
    p_branch: c.branch,
    p_shift: shift,
  });
  const counted = (m: string, drift = 0) => Math.max(0, summary.methods[m].expected_cents + drift);
  await rpc(owner, "close_shift", {
    p_org: c.org,
    p_branch: c.branch,
    p_shift: shift,
    p_counted_cash_cents: counted("cash", chance(r, 0.25) ? pick(r, [-5000, -2000, 1000, 2000]) : 0),
    p_counted_card_cents: counted("card"),
    p_counted_transfer_cents: counted("transfer"),
    p_note: null,
    p_tip_members: [],
  });

  c.fault?.(date, "afterClose");

  // Horas fijas del día y la marca de "generado", en UNA transacción con los disparadores apagados
  // solo en ella: o queda todo (día completo y marcado) o nada.
  const at = (minutes: number) => minutesToInstant(date, c.tz, minutes).toISOString();
  await c.pg.query("begin");
  try {
    await c.pg.query("set local session_replication_role = replica");
    for (const p of paid) {
      await c.pg.query("update public.orders set opened_at = $2, closed_at = $3 where id = $1", [p.orderId, at(p.openedAt), at(p.closedAt)]);
      await c.pg.query("update public.payments set created_at = $2 where order_id = $1", [p.orderId, at(p.closedAt)]);
    }
    for (const x of refundAt) await c.pg.query("update public.refunds set created_at = $2 where id = $1", [x.id, at(x.at)]);
    if (movement) await c.pg.query("update public.cash_movements set created_at = $2 where id = $1", [movement, at(12 * 60)]);
    await c.pg.query("update public.shifts set opened_at = $2, closed_at = $3, note = $4 where id = $1", [
      shift,
      at(9 * 60),
      at(22 * 60),
      `${DEMO_MARK}${date}`,
    ]);
    await c.pg.query("commit");
  } catch (e) {
    await c.pg.query("rollback");
    throw e;
  }
  return { orders: paid.length, cancelled, refunds, salesCents, sold };
}

// ------------------------------------------------------------------ ejecución

export async function seedDemoSales(
  opts: {
    env?: SeedEnv;
    dbUrl?: string;
    weeks?: number;
    today?: Date;
    log?: (m: string) => void;
    /** Solo pruebas: simula una falla en un paso del día. */
    fault?: (date: string, step: DemoStep) => void;
  } = {},
): Promise<DemoSummary> {
  const env = opts.env ?? loadSeedEnv();
  assertLocalSupabaseUrl(env.url);
  const dbUrl = opts.dbUrl ?? process.env.SUPABASE_DB_URL ?? readDotEnvLocal().SUPABASE_DB_URL ?? DEFAULT_DB_URL;
  assertLocalDbUrl(dbUrl);
  const weeks = opts.weeks ?? 6;
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > 26) throw new Error("weeks debe ser un entero de 1 a 26.");
  const log = opts.log ?? ((m: string) => console.log(m));
  const noSession = { auth: { persistSession: false, autoRefreshToken: false } } as const;
  const admin = createClient(env.url, env.serviceRoleKey, noSession);

  // Negocio de Mary Kekas del dueño de prueba (lo crea `npm run seed:marykekas`).
  let ownerId: string | undefined;
  for (let page = 1; !ownerId; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`listar usuarios: ${error.message}`);
    ownerId = data.users.find((u) => u.email?.toLowerCase() === env.ownerEmail.toLowerCase())?.id;
    if (data.users.length < 200) break;
  }
  const missing = "No encontré el negocio de Mary Kekas: corre primero `npm run seed:marykekas`.";
  if (!ownerId) throw new Error(missing);
  const orgs = must(await admin.from("orgs").select("id").eq("name", D.ORG_NAME), "buscar negocio");
  const mem = must(
    await admin.from("memberships").select("org_id").eq("user_id", ownerId).eq("role", "owner").in("org_id", orgs.map((o: { id: string }) => o.id)),
    "buscar membresía",
  );
  const org = (mem[0] as { org_id: string } | undefined)?.org_id;
  if (!org) throw new Error(missing);

  const branchRows = must(
    await admin.from("branches").select("id, timezone").eq("org_id", org).order("name").order("id").limit(1),
    "sucursal",
  ) as { id: string; timezone: string }[];
  if (branchRows.length === 0) throw new Error("El negocio no tiene sucursal.");
  const { id: branch, timezone: tz } = branchRows[0];

  // Sesiones: dueño y, si existe, el gerente de prueba (así "abrió" y "cobró" varían).
  const actors: SupabaseClient[] = [];
  for (const [email, password] of [[env.ownerEmail, env.ownerPassword], [env.managerEmail, env.managerPassword]] as const) {
    if (!email || !password) continue;
    const client = createClient(env.url, env.anonKey, noSession);
    const s = await client.auth.signInWithPassword({ email, password });
    if (!s.error) actors.push(client);
    else if (actors.length === 0) throw new Error(`iniciar sesión del dueño de prueba: ${s.error.message}`);
  }

  // Un turno abierto bloquearía el de la demostración: se avisa en vez de tocarlo.
  const open = must(await admin.from("shifts").select("id").eq("org_id", org).eq("branch_id", branch).eq("status", "open"), "turnos");
  if (open.length > 0) throw new Error("Hay un turno abierto en la sucursal: ciérralo antes de generar las ventas de demostración.");
  const failed = must(
    await admin.from("shifts").select("note").eq("org_id", org).eq("branch_id", branch).like("note", `${DEMO_FAILED}%`),
    "días fallidos",
  ) as { note: string }[];
  if (failed.length > 0) {
    log(
      `  Aviso: ${failed.length} día(s) de demostración fallaron a medias antes (${failed.map((f) => f.note.slice(DEMO_FAILED.length)).join(", ")}); sus ventas parciales siguen en la base. Para empezar limpio: npx supabase db reset y vuelve a sembrar.`,
    );
  }

  // Días ya generados (por la nota del corte).
  const marked = must(
    await admin.from("shifts").select("note").eq("org_id", org).eq("branch_id", branch).like("note", `${DEMO_MARK}%`),
    "marcas",
  ) as { note: string }[];
  const done = new Set(marked.map((m) => m.note.slice(DEMO_MARK.length)));

  // Catálogo del negocio.
  const products = must(
    await admin.from("products").select("id, name").eq("org_id", org).eq("active", true).order("sort_order").order("name"),
    "productos",
  ) as { id: string; name: string }[];
  const groups = must(await admin.from("modifier_groups").select("id, name").eq("org_id", org), "grupos") as { id: string; name: string }[];
  const guisadoGroup = groups.find((g) => g.name === D.GROUPS.guisado.name);
  const complementoGroup = groups.find((g) => g.name === D.GROUPS.complementos.name);
  if (!guisadoGroup || products.length === 0) throw new Error(missing);
  const links = must(
    await admin.from("product_modifier_groups").select("product_id").eq("org_id", org).eq("group_id", guisadoGroup.id),
    "enlaces",
  ) as { product_id: string }[];
  const foodIds = new Set(links.map((l) => l.product_id));
  const mods = must(await admin.from("modifiers").select("id, group_id").eq("org_id", org).eq("active", true), "opciones") as {
    id: string;
    group_id: string;
  }[];
  const tables = (
    must(await admin.from("dining_tables").select("id").eq("org_id", org).eq("branch_id", branch), "mesas") as { id: string }[]
  ).map((t) => t.id);
  const ctxBase = {
    fault: opts.fault,
    admin,
    actors,
    org,
    branch,
    tz,
    tables,
    food: products.filter((p) => foodIds.has(p.id)),
    drinks: products.filter((p) => !foodIds.has(p.id)),
    guisados: mods.filter((m) => m.group_id === guisadoGroup.id).map((m) => m.id),
    complementos: complementoGroup ? mods.filter((m) => m.group_id === complementoGroup.id).map((m) => m.id) : [],
  };
  if (ctxBase.food.length === 0 || ctxBase.drinks.length === 0 || ctxBase.guisados.length === 0 || tables.length === 0) {
    throw new Error(missing);
  }

  const pg = new Client({ connectionString: dbUrl });
  await pg.connect();
  const out: DemoSummary = { orgId: org, daysCreated: 0, daysSkipped: 0, orders: 0, cancelled: 0, refunds: 0, salesCents: 0 };
  try {
    const yesterday = addDays(localDate(opts.today ?? new Date(), tz), -1);
    const first = addDays(yesterday, -(weeks * 7 - 1));
    let carry: Sold[] = [];
    for (let i = 0, date = first; date <= yesterday; i++, date = addDays(date, 1)) {
      if (done.has(date)) {
        out.daysSkipped++;
        continue;
      }
      const day = await runDay({ ...ctxBase, pg }, date, Math.floor(i / 7), carry);
      carry = day.sold;
      out.daysCreated++;
      out.orders += day.orders;
      out.cancelled += day.cancelled;
      out.refunds += day.refunds;
      out.salesCents += day.salesCents;
      log(`  ${date}: ${day.orders} cuentas, ${day.refunds} reembolsos`);
    }
  } finally {
    await pg.end();
  }
  return out;
}

// ------------------------------------------------------------ ejecución directa

if (/demo-sales\.ts$/.test(process.argv[1] ?? "")) {
  const weeks = process.argv[2] ? Number(process.argv[2]) : undefined;
  seedDemoSales({ weeks })
    .then((r) => {
      console.log(
        [
          "Ventas de demostración de Mary Kekas (solo local)",
          `  negocio: ${r.orgId}`,
          `  días generados: ${r.daysCreated}, ya existían: ${r.daysSkipped}`,
          `  cuentas cobradas: ${r.orders}, canceladas: ${r.cancelled}, reembolsos: ${r.refunds}`,
          `  ventas: $${(r.salesCents / 100).toFixed(2)}`,
        ].join("\n"),
      );
    })
    .catch((e) => {
      console.error(e instanceof Error ? e.message : "el seed de ventas falló");
      process.exit(1);
    });
}
