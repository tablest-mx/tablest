import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";

/**
 * Promociones (migración 0012): reglas "x por y" y "n por un precio" con días,
 * horario y vigencia, y los productos/secciones a los que aplican. Además, el
 * `active` de los grupos de opciones (pendiente de la Tarea 2). Las defensas de la
 * propia base (checks, claves foráneas compuestas) se prueban con la clave de
 * servicio, que se salta el RLS; los permisos, con sesiones reales.
 */

const env = loadLocalEnv();

const CHECK = "23514";
const FK = "23503";
const UNIQUE = "23505";
const DENIED = "42501";
const COUNT = { count: "exact" } as const;

type Row = Record<string, unknown>;

let db: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: TestUser;
let cashier: TestUser;
let waiter: TestUser;
const orgIds: string[] = [];
const userIds: string[] = [];

async function addMember(org: OrgWithOwner, role: "manager" | "cashier" | "waiter"): Promise<TestUser> {
  const user = await createUser(role);
  userIds.push(user.userId);
  const { error } = await adminClient()
    .from("memberships")
    .insert({ org_id: org.orgId, user_id: user.userId, role, display_name: `${role} de prueba` });
  if (error) throw new Error(error.message);
  return user;
}

async function insertId(table: string, row: Row): Promise<string> {
  const { data, error } = await adminClient().from(table).insert(row).select("id").single<{ id: string }>();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id;
}

const baseOf = new Map<string, { categoryId: string; taxId: string }>();

async function product(orgId: string, name = "Pambazo"): Promise<string> {
  let base = baseOf.get(orgId);
  if (!base) {
    const categoryId = await insertId("categories", { org_id: orgId, name: "Antojitos" });
    const { data, error } = await adminClient()
      .from("taxes")
      .select("id")
      .eq("org_id", orgId)
      .eq("name", "IVA 16 %")
      .single<{ id: string }>();
    if (error) throw new Error(error.message);
    base = { categoryId, taxId: data.id };
    baseOf.set(orgId, base);
  }
  return insertId("products", {
    org_id: orgId,
    category_id: base.categoryId,
    tax_id: base.taxId,
    name,
    base_price_cents: 0,
  });
}

const group = (orgId: string, name: string) => insertId("modifier_groups", { org_id: orgId, name });
const section = (orgId: string, groupId: string, name: string) =>
  insertId("modifier_sections", { org_id: orgId, group_id: groupId, name });

/** Una promoción válida "3x2" con los cambios que se pidan. */
const x2 = (orgId: string, over: Row = {}): Row => ({
  org_id: orgId,
  name: "3x2 en pambazos",
  kind: "x_for_y",
  buy_qty: 3,
  pay_qty: 2,
  days_of_week: [3, 4],
  ...over,
});

/** Una promoción válida "3 por $100" con los cambios que se pidan. */
const nfp = (orgId: string, over: Row = {}): Row => ({
  org_id: orgId,
  name: "3 por $100",
  kind: "n_for_price",
  qty: 3,
  price_cents: 10000,
  days_of_week: [2, 3],
  ...over,
});

async function tree(orgId: string) {
  const prod = await product(orgId);
  const prod2 = await product(orgId, "Quesadilla");
  const guisado = await group(orgId, "Guisado");
  const verde = await section(orgId, guisado, "Verde");
  const roja = await section(orgId, guisado, "Roja");
  const promo = await insertId("promotions", x2(orgId));
  const promo2 = await insertId("promotions", nfp(orgId));
  await insertId("promotion_targets", { org_id: orgId, promotion_id: promo, product_id: prod });
  await insertId("promotion_targets", { org_id: orgId, promotion_id: promo2, product_id: prod2, section_id: verde });
  return { orgId, prod, prod2, guisado, verde, roja, promo, promo2 };
}
type Tree = Awaited<ReturnType<typeof tree>>;

let ta: Tree;
let tb: Tree;

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Promociones A ${run}`);
  b = await createOrgWithOwner(`Promociones B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  manager = await addMember(a, "manager");
  cashier = await addMember(a, "cashier");
  waiter = await addMember(a, "waiter");
  ta = await tree(a.orgId);
  tb = await tree(b.orgId);
}, 60_000);

afterAll(async () => {
  try {
    await cleanup(orgIds, userIds);
  } finally {
    await db?.end();
  }
}, 60_000);

const ins = (row: Row) => adminClient().from("promotions").insert(row);

describe("ejemplos de la especificación", () => {
  it("'3x2 en pambazos' y '3 por $100 en quesadillas de sección verde' se pueden crear", async () => {
    const p = await product(a.orgId, "Pambazo de ejemplo");
    const q = await product(a.orgId, "Quesadilla de ejemplo");
    const g = await group(a.orgId, "Guisado de ejemplo");
    const verde = await section(a.orgId, g, "Verde");
    const r1 = await a.client.from("promotions").insert(x2(a.orgId, { name: "3x2 ejemplo" })).select("*").single();
    expect(r1.error, r1.error?.message).toBeNull();
    expect(r1.data).toMatchObject({
      kind: "x_for_y", buy_qty: 3, pay_qty: 2, qty: null, price_cents: null, days_of_week: [3, 4],
      time_from: null, time_to: null, valid_from: null, valid_to: null,
      priority: 0, combinable: false, active: true,
    });
    const r2 = await a.client.from("promotions").insert(nfp(a.orgId, { name: "3 por 100 ejemplo" })).select("*").single();
    expect(r2.error, r2.error?.message).toBeNull();
    expect(r2.data).toMatchObject({ kind: "n_for_price", qty: 3, price_cents: 10000, buy_qty: null, pay_qty: null });
    const t1 = await a.client.from("promotion_targets").insert({ org_id: a.orgId, promotion_id: r1.data!.id, product_id: p });
    expect(t1.error, t1.error?.message).toBeNull();
    const t2 = await a.client
      .from("promotion_targets")
      .insert({ org_id: a.orgId, promotion_id: r2.data!.id, product_id: q, section_id: verde });
    expect(t2.error, t2.error?.message).toBeNull();
  });

  it("sin indicar días, la promoción aplica los siete", async () => {
    const id = await insertId("promotions", {
      org_id: a.orgId, name: "Todos los días", kind: "x_for_y", buy_qty: 2, pay_qty: 1,
    });
    const { rows } = await db.query("select days_of_week from public.promotions where id = $1", [id]);
    expect(rows).toEqual([{ days_of_week: [1, 2, 3, 4, 5, 6, 7] }]);
  });
});

describe("x_for_y", () => {
  it("exige buy_qty > pay_qty >= 1 y no admite qty ni price_cents", async () => {
    const bad: Row[] = [
      { buy_qty: 2, pay_qty: 2 },
      { buy_qty: 2, pay_qty: 3 },
      { buy_qty: 3, pay_qty: 0 },
      { buy_qty: 3, pay_qty: -1 },
      { buy_qty: null, pay_qty: 1 },
      { buy_qty: 3, pay_qty: null },
      { buy_qty: null, pay_qty: null },
      { qty: 3 },
      { price_cents: 100 },
      { qty: 3, price_cents: 100 },
    ];
    for (const over of bad) {
      const res = await ins(x2(a.orgId, over));
      expect(res.error?.code, JSON.stringify(over)).toBe(CHECK);
    }
    for (const over of [{ buy_qty: 2, pay_qty: 1 }, { buy_qty: 10, pay_qty: 9 }, { buy_qty: 3, pay_qty: 2 }]) {
      const res = await ins(x2(a.orgId, over));
      expect(res.error, JSON.stringify(over)).toBeNull();
    }
  });

  it("al editar tampoco: el dueño no puede dejar buy_qty <= pay_qty ni agregar qty", async () => {
    for (const change of [{ buy_qty: 2 }, { pay_qty: 3 }, { pay_qty: 0 }, { qty: 3 }, { price_cents: 5 }]) {
      const res = await a.client.from("promotions").update(change).eq("id", ta.promo);
      expect(res.error?.code, JSON.stringify(change)).toBe(CHECK);
    }
    const ok = await a.client.from("promotions").update({ buy_qty: 4, pay_qty: 3 }, COUNT).eq("id", ta.promo);
    expect(ok.error).toBeNull();
    expect(ok.count).toBe(1);
    // Restablece para las demás pruebas.
    await a.client.from("promotions").update({ buy_qty: 3, pay_qty: 2 }).eq("id", ta.promo);
  });

  it("cambiar de kind exige cambiar también los campos que le tocan", async () => {
    const bad = await a.client.from("promotions").update({ kind: "n_for_price" }).eq("id", ta.promo);
    expect(bad.error?.code).toBe(CHECK);
    const id = await insertId("promotions", x2(a.orgId, { name: "Convertible" }));
    const ok = await a.client
      .from("promotions")
      .update({ kind: "n_for_price", buy_qty: null, pay_qty: null, qty: 2, price_cents: 0 }, COUNT)
      .eq("id", id);
    expect(ok.error, ok.error?.message).toBeNull();
    expect(ok.count).toBe(1);
  });
});

describe("n_for_price", () => {
  it("exige qty >= 2 y price_cents >= 0, y no admite buy_qty ni pay_qty", async () => {
    const bad: Row[] = [
      { qty: 1 },
      { qty: 0 },
      { qty: -3 },
      { qty: null },
      { price_cents: -1 },
      { price_cents: null },
      { buy_qty: 3 },
      { pay_qty: 2 },
      { buy_qty: 3, pay_qty: 2 },
    ];
    for (const over of bad) {
      const res = await ins(nfp(a.orgId, over));
      expect(res.error?.code, JSON.stringify(over)).toBe(CHECK);
    }
    for (const over of [{ qty: 2 }, { price_cents: 0 }, { qty: 12, price_cents: 99900 }]) {
      const res = await ins(nfp(a.orgId, over));
      expect(res.error, JSON.stringify(over)).toBeNull();
    }
  });

  it("un kind desconocido se rechaza", async () => {
    for (const kind of ["", "percent", "X_FOR_Y", null]) {
      const res = await ins(x2(a.orgId, { kind }));
      expect(res.error?.code, String(kind)).toBe(kind === null ? "23502" : CHECK);
    }
  });
});

describe("días, horario y vigencia", () => {
  it("days_of_week no puede estar vacío ni tener valores fuera de 1 a 7 ni repetidos", async () => {
    const bad: unknown[][] = [[], [0], [8], [1, 8], [-1, 2], [3, 3], [1, 2, 1], [1, 2, 3, 4, 5, 6, 7, 7], [null, 2]];
    for (const days of bad) {
      const res = await ins(x2(a.orgId, { days_of_week: days }));
      expect(res.error?.code, JSON.stringify(days)).toBe(CHECK);
    }
    const nul = await ins(x2(a.orgId, { days_of_week: null }));
    expect(nul.error?.code).toBe("23502");
    for (const days of [[1], [7], [3, 4], [7, 1, 3], [1, 2, 3, 4, 5, 6, 7]]) {
      const res = await ins(x2(a.orgId, { days_of_week: days }));
      expect(res.error, JSON.stringify(days)).toBeNull();
    }
    // También al editar.
    const upd = await a.client.from("promotions").update({ days_of_week: [] }).eq("id", ta.promo);
    expect(upd.error?.code).toBe(CHECK);
    const upd2 = await a.client.from("promotions").update({ days_of_week: [2, 2] }).eq("id", ta.promo);
    expect(upd2.error?.code).toBe(CHECK);
  });

  it("time_from debe ser menor que time_to cuando ambos existen, y se piden los dos o ninguno", async () => {
    const bad: Row[] = [
      { time_from: "12:00", time_to: "12:00" },
      { time_from: "18:00", time_to: "09:00" },
      { time_from: "12:00", time_to: null },
      { time_from: null, time_to: "12:00" },
    ];
    for (const over of bad) {
      const res = await ins(x2(a.orgId, over));
      expect(res.error?.code, JSON.stringify(over)).toBe(CHECK);
    }
    for (const over of [
      { time_from: "09:00", time_to: "11:30" },
      { time_from: "00:00", time_to: "23:59" },
      { time_from: null, time_to: null },
    ]) {
      const res = await ins(x2(a.orgId, over));
      expect(res.error, JSON.stringify(over)).toBeNull();
    }
  });

  it("valid_from no puede ser posterior a valid_to (pueden faltar uno o ambos, o ser iguales)", async () => {
    const bad = await ins(x2(a.orgId, { valid_from: "2026-12-31", valid_to: "2026-01-01" }));
    expect(bad.error?.code).toBe(CHECK);
    for (const over of [
      { valid_from: "2026-01-01", valid_to: "2026-12-31" },
      { valid_from: "2026-05-05", valid_to: "2026-05-05" },
      { valid_from: "2026-05-05", valid_to: null },
      { valid_from: null, valid_to: "2026-05-05" },
      { valid_from: null, valid_to: null },
    ]) {
      const res = await ins(x2(a.orgId, over));
      expect(res.error, JSON.stringify(over)).toBeNull();
    }
    const upd = await a.client
      .from("promotions")
      .update({ valid_from: "2027-01-01", valid_to: "2026-01-01" })
      .eq("id", ta.promo);
    expect(upd.error?.code).toBe(CHECK);
  });

  it("nombre vacío, con espacios sobrantes o de más de 120 caracteres se rechaza", async () => {
    for (const name of ["", "   ", " con espacios ", "x".repeat(121)]) {
      const res = await ins(x2(a.orgId, { name }));
      expect(res.error?.code, `"${name.slice(0, 10)}"`).toBe(CHECK);
    }
    expect((await ins(x2(a.orgId, { name: "x".repeat(120) }))).error).toBeNull();
  });
});

describe("objetivos de la promoción", () => {
  it("un objetivo no puede apuntar a un producto de otro negocio", async () => {
    const admin = adminClient();
    const cases: [string, Row][] = [
      ["producto de B", { org_id: a.orgId, promotion_id: ta.promo, product_id: tb.prod }],
      ["promoción de B", { org_id: a.orgId, promotion_id: tb.promo, product_id: ta.prod }],
      ["todo de B declarado en A", { org_id: a.orgId, promotion_id: tb.promo, product_id: tb.prod2 }],
      ["producto de A declarado en B", { org_id: b.orgId, promotion_id: tb.promo, product_id: ta.prod }],
      ["producto inexistente", { org_id: a.orgId, promotion_id: ta.promo, product_id: randomUUID() }],
      ["promoción inexistente", { org_id: a.orgId, promotion_id: randomUUID(), product_id: ta.prod }],
    ];
    for (const [what, row] of cases) {
      const res = await admin.from("promotion_targets").insert(row);
      expect(res.error?.code, `${what} (clave de servicio)`).toBe(FK);
    }
    // Con la sesión del dueño, que sí puede escribir en su negocio: solo falla la integridad.
    const viaOwner = await a.client
      .from("promotion_targets")
      .insert({ org_id: a.orgId, promotion_id: ta.promo, product_id: tb.prod });
    expect(viaOwner.error?.code).toBe(FK);
    // Control: con referencias propias entra.
    const ok = await a.client
      .from("promotion_targets")
      .insert({ org_id: a.orgId, promotion_id: ta.promo, product_id: ta.prod2 });
    expect(ok.error, ok.error?.message).toBeNull();
  });

  it("la sección opcional debe existir en el mismo negocio (y puede faltar)", async () => {
    const admin = adminClient();
    const cross = await admin
      .from("promotion_targets")
      .insert({ org_id: a.orgId, promotion_id: ta.promo, product_id: ta.prod, section_id: tb.verde });
    expect(cross.error?.code).toBe(FK);
    const viaOwner = await a.client
      .from("promotion_targets")
      .insert({ org_id: a.orgId, promotion_id: ta.promo, product_id: ta.prod, section_id: tb.verde });
    expect(viaOwner.error?.code).toBe(FK);
    const ghost = await admin
      .from("promotion_targets")
      .insert({ org_id: a.orgId, promotion_id: ta.promo, product_id: ta.prod, section_id: randomUUID() });
    expect(ghost.error?.code).toBe(FK);
    const own = await a.client
      .from("promotion_targets")
      .insert({ org_id: a.orgId, promotion_id: ta.promo, product_id: ta.prod, section_id: ta.roja });
    expect(own.error, own.error?.message).toBeNull();
  });

  it("el mismo producto y sección no se apunta dos veces en una promoción (la sección nula cuenta como valor)", async () => {
    const t = await tree(a.orgId);
    const base = { org_id: a.orgId, promotion_id: t.promo };
    // Sin sección: ya existe (promo, prod, null).
    const dupNull = await adminClient().from("promotion_targets").insert({ ...base, product_id: t.prod });
    expect(dupNull.error?.code).toBe(UNIQUE);
    const dupNullExplicit = await adminClient()
      .from("promotion_targets")
      .insert({ ...base, product_id: t.prod, section_id: null });
    expect(dupNullExplicit.error?.code).toBe(UNIQUE);
    // Con sección: ya existe (promo2, prod2, verde).
    const dupSection = await adminClient()
      .from("promotion_targets")
      .insert({ org_id: a.orgId, promotion_id: t.promo2, product_id: t.prod2, section_id: t.verde });
    expect(dupSection.error?.code).toBe(UNIQUE);
    // El mismo producto con otra sección, o con y sin sección, o en otra promoción, sí.
    const otherSection = await adminClient()
      .from("promotion_targets")
      .insert({ org_id: a.orgId, promotion_id: t.promo2, product_id: t.prod2, section_id: t.roja });
    expect(otherSection.error).toBeNull();
    const withSection = await adminClient()
      .from("promotion_targets")
      .insert({ ...base, product_id: t.prod, section_id: t.verde });
    expect(withSection.error).toBeNull();
    const otherPromo = await adminClient()
      .from("promotion_targets")
      .insert({ org_id: a.orgId, promotion_id: t.promo2, product_id: t.prod });
    expect(otherPromo.error).toBeNull();
  });

  it("un objetivo no se edita (solo se agrega o se quita)", async () => {
    const t = await tree(a.orgId);
    for (const change of [
      { product_id: t.prod2 }, { section_id: t.roja }, { promotion_id: t.promo2 }, { org_id: b.orgId },
    ]) {
      const res = await a.client.from("promotion_targets").update(change).eq("promotion_id", t.promo).eq("product_id", t.prod);
      expect(res.error?.code, JSON.stringify(Object.keys(change))).toBe(DENIED);
    }
  });
});

describe("borrados: qué se arrastra y qué se protege", () => {
  it("borrar una promoción arrastra sus objetivos y solo los suyos", async () => {
    const t = await tree(a.orgId);
    const count = async (id: string) =>
      (await db.query("select 1 from public.promotion_targets where promotion_id = $1", [id])).rows.length;
    expect(await count(t.promo)).toBe(1);
    const del = await a.client.from("promotions").delete(COUNT).eq("id", t.promo);
    expect(del.error, del.error?.message).toBeNull();
    expect(del.count).toBe(1);
    expect(await count(t.promo)).toBe(0);
    expect(await count(t.promo2)).toBe(1);
  });

  it("una sección apuntada por un objetivo no se borra (restrict); sin objetivo, sí", async () => {
    const t = await tree(a.orgId);
    const blocked = await a.client.from("modifier_sections").delete().eq("id", t.verde);
    expect(blocked.error?.code).toBe(FK);
    const free = await a.client.from("modifier_sections").delete(COUNT).eq("id", t.roja);
    expect(free.error).toBeNull();
    expect(free.count).toBe(1);
    // Quitado el objetivo, la sección se puede borrar.
    const rm = await a.client.from("promotion_targets").delete(COUNT).eq("promotion_id", t.promo2).eq("product_id", t.prod2);
    expect(rm.count).toBe(1);
    const now = await a.client.from("modifier_sections").delete(COUNT).eq("id", t.verde);
    expect(now.error).toBeNull();
    expect(now.count).toBe(1);
  });

  it("borrar un producto (solo el servidor puede) arrastra sus objetivos pero no la promoción", async () => {
    const t = await tree(a.orgId);
    const del = await adminClient().from("products").delete().eq("id", t.prod);
    expect(del.error, del.error?.message).toBeNull();
    const targets = await db.query("select 1 from public.promotion_targets where product_id = $1", [t.prod]);
    expect(targets.rows).toHaveLength(0);
    const promo = await db.query("select 1 from public.promotions where id = $1", [t.promo]);
    expect(promo.rows).toHaveLength(1);
  });

  it("al borrar el negocio se borra en cascada todo, aunque haya secciones apuntadas", async () => {
    const tmp = await createOrgWithOwner(`Efímero ${randomUUID()}`);
    userIds.push(tmp.userId);
    await tree(tmp.orgId);
    for (const table of ["promotions", "promotion_targets"]) {
      const { rows } = await db.query(`select 1 from public.${table} where org_id = $1`, [tmp.orgId]);
      expect(rows.length, `${table} antes de borrar`).toBeGreaterThan(0);
    }
    const del = await adminClient().from("orgs").delete().eq("id", tmp.orgId);
    expect(del.error, del.error?.message).toBeNull();
    for (const table of ["products", "modifier_sections", "promotions", "promotion_targets"]) {
      const { rows } = await db.query(`select 1 from public.${table} where org_id = $1`, [tmp.orgId]);
      expect(rows, table).toHaveLength(0);
    }
  });
});

interface WriteSpec {
  table: string;
  insert: Row;
  find: Row;
  key: Row;
  update: Row | null;
  del: Row;
}

function writeSpecs(t: Tree, tag = randomUUID().slice(0, 6)): WriteSpec[] {
  return [
    {
      table: "promotions",
      insert: nfp(t.orgId, { name: `Nueva ${tag}`, qty: 4, price_cents: 15000 }),
      find: { name: `Nueva ${tag}` },
      key: { id: t.promo },
      update: { name: `Renombrada ${tag}`, priority: 5, combinable: true, active: false },
      del: { id: t.promo2 },
    },
    {
      table: "promotion_targets",
      insert: { org_id: t.orgId, promotion_id: t.promo, product_id: t.prod2 },
      find: { promotion_id: t.promo, product_id: t.prod2 },
      key: { promotion_id: t.promo, product_id: t.prod },
      update: null, // sin privilegio de UPDATE
      del: { promotion_id: t.promo, product_id: t.prod }, // la promoción 2 se borra antes y arrastra el suyo
    },
  ];
}

const rowsWhere = async (table: string, where: Row) => {
  const cols = Object.keys(where);
  const { rows } = await db.query(
    `select * from public.${table} where ${cols.map((c, i) => `${c} = $${i + 1}`).join(" and ")} order by 1`,
    cols.map((c) => where[c]),
  );
  return rows;
};

describe("permisos: lectura para miembros, escritura solo con catalog.manage", () => {
  it("un cajero no escribe y un miembro lee", async () => {
    const t = await tree(a.orgId);
    for (const user of [a, manager, cashier, waiter]) {
      for (const { table } of writeSpecs(t)) {
        const res = await user.client.from(table).select("org_id");
        expect(res.error, `${table}: ${res.error?.message}`).toBeNull();
        expect(res.data!.length, `${table} sin filas visibles`).toBeGreaterThan(0);
        expect(new Set(res.data!.map((r) => r.org_id)), table).toEqual(new Set([a.orgId]));
      }
    }
    for (const user of [cashier, waiter]) {
      for (const s of writeSpecs(t)) {
        const keyBefore = await rowsWhere(s.table, s.key);
        const delBefore = await rowsWhere(s.table, s.del);
        expect(keyBefore.length, `${s.table}: fila a modificar`).toBe(1);
        expect(delBefore.length, `${s.table}: fila a borrar`).toBe(1);

        const insRes = await user.client.from(s.table).insert(s.insert);
        expect(insRes.error?.code, `insert ${s.table}`).toBe(DENIED);
        expect(await rowsWhere(s.table, s.find), `insert ${s.table}: no debe quedar fila`).toEqual([]);

        if (s.update) {
          const upd = await user.client.from(s.table).update(s.update, COUNT).match(s.key);
          expect(upd.error, `update ${s.table}: ${upd.error?.message}`).toBeNull();
          expect(upd.count, `update ${s.table}`).toBe(0);
          expect(await rowsWhere(s.table, s.key), `update ${s.table}`).toEqual(keyBefore);
        }

        const del = await user.client.from(s.table).delete(COUNT).match(s.del);
        expect(del.error, `delete ${s.table}: ${del.error?.message}`).toBeNull();
        expect(del.count, `delete ${s.table}`).toBe(0);
        expect(await rowsWhere(s.table, s.del), `delete ${s.table}`).toEqual(delBefore);
      }
    }
  });

  it.each([
    ["dueño", () => a],
    ["gerente", () => manager],
  ])("el %s sí escribe en ambas tablas (control positivo)", async (_label, who) => {
    const t = await tree(a.orgId);
    const user = who();
    for (const s of writeSpecs(t)) {
      const insRes = await user.client.from(s.table).insert(s.insert);
      expect(insRes.error, `insert ${s.table}: ${insRes.error?.message}`).toBeNull();
      expect((await rowsWhere(s.table, s.find)).length, `insert ${s.table}`).toBe(1);

      if (s.update) {
        const upd = await user.client.from(s.table).update(s.update, COUNT).match(s.key);
        expect(upd.error, `update ${s.table}: ${upd.error?.message}`).toBeNull();
        expect(upd.count, `update ${s.table}`).toBe(1);
        const after = (await rowsWhere(s.table, s.key))[0];
        for (const [col, value] of Object.entries(s.update)) expect(after[col], `${s.table}.${col}`).toBe(value);
      }

      const del = await user.client.from(s.table).delete(COUNT).match(s.del);
      expect(del.error, `delete ${s.table}: ${del.error?.message}`).toBeNull();
      expect(del.count, `delete ${s.table}`).toBe(1);
      expect(await rowsWhere(s.table, s.del), `delete ${s.table}`).toEqual([]);
    }
  });

  it("el permiso se lee de role_permissions: sin catalog.manage el gerente deja de escribir", async () => {
    const strip = () =>
      db.query("delete from public.role_permissions where org_id = $1 and role = 'manager' and permission_key = 'catalog.manage'", [a.orgId]);
    await strip();
    try {
      const t = await tree(a.orgId);
      for (const s of writeSpecs(t)) {
        const insRes = await manager.client.from(s.table).insert(s.insert);
        expect(insRes.error?.code, `insert ${s.table}`).toBe(DENIED);
        if (s.update) {
          const upd = await manager.client.from(s.table).update(s.update, COUNT).match(s.key);
          expect(upd.count, `update ${s.table}`).toBe(0);
        }
        const del = await manager.client.from(s.table).delete(COUNT).match(s.del);
        expect(del.count, `delete ${s.table}`).toBe(0);
      }
      const read = await manager.client.from("promotions").select("id").eq("id", t.promo);
      expect(read.data).toEqual([{ id: t.promo }]);
    } finally {
      await db.query(
        "insert into public.role_permissions (org_id, role, permission_key) values ($1, 'manager', 'catalog.manage') on conflict do nothing",
        [a.orgId],
      );
    }
  });

  it("el dueño de A no ve ni escribe nada de B en estas tablas", async () => {
    for (const table of ["promotions", "promotion_targets"]) {
      const read = await a.client.from(table).select("org_id").eq("org_id", b.orgId);
      expect(read.data, table).toEqual([]);
    }
    const insRes = await a.client.from("promotions").insert(x2(b.orgId));
    expect(insRes.error?.code).toBe(DENIED);
    const move = await a.client.from("promotions").update({ org_id: b.orgId }).eq("id", ta.promo);
    expect(move.error?.code).toBe(DENIED);
  });
});

describe("privilegios de columna y de tabla de authenticated", () => {
  const TABLES = ["promotions", "promotion_targets"];
  const PROMO_COLS = [
    "active", "buy_qty", "combinable", "days_of_week", "kind", "name", "pay_qty", "price_cents",
    "priority", "qty", "time_from", "time_to", "valid_from", "valid_to",
  ];
  const EXPECTED: Record<string, { insert: string[]; update: string[]; del: boolean }> = {
    promotions: { insert: [...PROMO_COLS, "org_id"].sort(), update: PROMO_COLS, del: true },
    promotion_targets: { insert: ["org_id", "product_id", "promotion_id", "section_id"], update: [], del: true },
  };

  it("authenticated tiene exactamente estas columnas escribibles y estos DELETE", async () => {
    const { rows } = await db.query<{ t: string; col: string; sel: boolean; ins: boolean; upd: boolean }>(
      `select c.relname as t, a.attname as col,
              has_column_privilege('authenticated', c.oid, a.attnum, 'select') as sel,
              has_column_privilege('authenticated', c.oid, a.attnum, 'insert') as ins,
              has_column_privilege('authenticated', c.oid, a.attnum, 'update') as upd
         from pg_class c
         join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        where c.relnamespace = 'public'::regnamespace and c.relname = any($1)
        order by 1, 2`,
      [TABLES],
    );
    for (const table of TABLES) {
      const cols = rows.filter((r) => r.t === table);
      expect(cols.length, table).toBeGreaterThan(0);
      expect(cols.filter((c) => !c.sel).map((c) => c.col), `${table}: columnas sin lectura`).toEqual([]);
      expect(cols.filter((c) => c.ins).map((c) => c.col).sort(), `${table}: insert`).toEqual(EXPECTED[table].insert);
      expect(cols.filter((c) => c.upd).map((c) => c.col).sort(), `${table}: update`).toEqual(EXPECTED[table].update);
      const { rows: del } = await db.query<{ ok: boolean; table_insert: boolean; table_update: boolean }>(
        `select has_table_privilege('authenticated', $1, 'delete') as ok,
                has_table_privilege('authenticated', $1, 'insert') as table_insert,
                has_table_privilege('authenticated', $1, 'update') as table_update`,
        [`public.${table}`],
      );
      expect(del[0].ok, `${table}: delete`).toBe(EXPECTED[table].del);
      expect([del[0].table_insert, del[0].table_update], `${table}: privilegio de tabla`).toEqual([false, false]);
    }
  });

  it("la clave de servicio conserva todo y anon no tiene nada", async () => {
    for (const table of TABLES) {
      const { rows } = await db.query<{ service: boolean; anon: boolean }>(
        `select has_table_privilege('service_role', $1, 'select, insert, update, delete') as service,
                (has_table_privilege('anon', $1, 'select, insert, update, delete, truncate, references, trigger')
                  or has_any_column_privilege('anon', $1, 'select, insert, update, references')) as anon`,
        [`public.${table}`],
      );
      expect(rows[0], table).toEqual({ service: true, anon: false });
    }
  });
});

describe("modifier_groups.active (pendiente de la Tarea 2)", () => {
  it("un grupo nuevo nace activo", async () => {
    const id = await group(a.orgId, "Nace activo");
    const { rows } = await db.query("select active from public.modifier_groups where id = $1", [id]);
    expect(rows).toEqual([{ active: true }]);
  });

  it.each([
    ["dueño", () => a],
    ["gerente", () => manager],
  ])("el %s puede desactivar y reactivar un grupo", async (_label, who) => {
    const id = await group(a.orgId, `Desactivable ${randomUUID().slice(0, 6)}`);
    const off = await who().client.from("modifier_groups").update({ active: false }, COUNT).eq("id", id);
    expect(off.error, off.error?.message).toBeNull();
    expect(off.count).toBe(1);
    expect((await rowsWhere("modifier_groups", { id }))[0].active).toBe(false);
    const on = await who().client.from("modifier_groups").update({ active: true }, COUNT).eq("id", id);
    expect(on.count).toBe(1);
    expect((await rowsWhere("modifier_groups", { id }))[0].active).toBe(true);
  });

  it("un grupo puede nacer inactivo desde el cliente", async () => {
    const res = await a.client
      .from("modifier_groups")
      .insert({ org_id: a.orgId, name: `Inactivo ${randomUUID().slice(0, 6)}`, active: false });
    expect(res.error, res.error?.message).toBeNull();
  });

  it.each([
    ["cajero", () => cashier],
    ["mesero", () => waiter],
  ])("el %s no puede desactivar un grupo", async (_label, who) => {
    const id = await group(a.orgId, `Protegido ${randomUUID().slice(0, 6)}`);
    const res = await who().client.from("modifier_groups").update({ active: false }, COUNT).eq("id", id);
    expect(res.error, res.error?.message).toBeNull();
    expect(res.count).toBe(0);
    expect((await rowsWhere("modifier_groups", { id }))[0].active).toBe(true);
  });

  it("el dueño de A no desactiva un grupo de B", async () => {
    const res = await a.client.from("modifier_groups").update({ active: false }, COUNT).eq("id", tb.guisado);
    expect(res.count).toBe(0);
    expect((await rowsWhere("modifier_groups", { id: tb.guisado }))[0].active).toBe(true);
  });
});
