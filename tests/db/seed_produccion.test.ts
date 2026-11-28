import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getProduct, listProducts, setProductActive, setSectionPrices } from "@/lib/catalog/service-products";
import { seedProduction, type ProductionEnv, type ProductionInput } from "../../scripts/seed/produccion";
import { adminClient, cleanup } from "./helpers";
import { loadLocalEnv } from "./helpers/local-env";

/**
 * Seed de producción contra Supabase LOCAL: crea negocio, sucursal (zona), dueño, impuestos y
 * mesas; NUNCA crea empleados de prueba, PIN, propinas, checador ni ventas; es idempotente y no
 * pisa ediciones al volver a correr con catálogo.
 */

const local = loadLocalEnv();
const env: ProductionEnv = { url: local.url, anonKey: local.anonKey, serviceRoleKey: local.serviceRoleKey };
const quiet = { log: () => {} };
const password = () => `Prod-${randomUUID()}-Aa1`;
const email = () => `dueno-${randomUUID()}@pruebas-locales.mx`;

const input = (over: Partial<ProductionInput> = {}): ProductionInput => ({
  orgName: `Negocio real ${randomUUID().slice(0, 8)}`,
  branchName: "Matriz",
  timezone: "America/Cancun",
  ownerEmail: email(),
  ownerPassword: password(),
  ownerName: "Dueña",
  tables: ["Mesa 1", "Mesa 2", "Barra"],
  ...over,
});

const orgIds: string[] = [];
const userIds: string[] = [];
const db = adminClient();

async function count(table: string, orgId: string): Promise<number> {
  const r = await db.from(table).select("*", { count: "exact", head: true }).eq("org_id", orgId);
  if (r.error) throw new Error(`${table}: ${r.error.message}`);
  return r.count ?? 0;
}

async function testAccounts(): Promise<number> {
  let n = 0;
  for (let page = 1; ; page++) {
    const { data } = await db.auth.admin.listUsers({ page, perPage: 200 });
    n += data.users.filter((u) => u.email?.toLowerCase().endsWith("@marykekas.test")).length;
    if (data.users.length < 200) return n;
  }
}

const TABLES = [
  "branches",
  "memberships",
  "taxes",
  "dining_tables",
  "categories",
  "products",
  "promotions",
  "staff_members",
  "shift_schedule_slots",
  "tip_areas",
  "orders",
  "shifts",
  "time_entries",
  "devices",
];

let base: ProductionInput;
let orgId = "";
let testAccountsBefore = 0;

beforeAll(async () => {
  testAccountsBefore = await testAccounts();
  base = input();
  const r = await seedProduction({ env, input: base, options: { catalog: "vacio", photos: false }, ...quiet });
  orgId = r.orgId;
  orgIds.push(orgId);
  userIds.push(r.ownerId);
  expect(r).toMatchObject({ created: true, ownerCreated: true });
}, 120_000);

afterAll(async () => {
  const files = await db.storage.from("catalog").list(orgId);
  if (files.data?.length) await db.storage.from("catalog").remove(files.data.map((f) => `${orgId}/${f.name}`));
  await cleanup(orgIds, userIds);
});

describe("seed de producción (catálogo vacío)", () => {
  it("crea negocio, sucursal en America/Cancun, dueña sin PIN, impuestos y mesas", async () => {
    const { data: org } = await db.from("orgs").select("name").eq("id", orgId).single();
    expect(org!.name).toBe(base.orgName);
    const { data: branches } = await db.from("branches").select("name, timezone").eq("org_id", orgId);
    expect(branches).toEqual([{ name: "Matriz", timezone: "America/Cancun" }]);
    const { data: members } = await db.from("memberships").select("role, display_name, pin_hash, user_id").eq("org_id", orgId);
    expect(members).toEqual([{ role: "owner", display_name: "Dueña", pin_hash: null, user_id: userIds[0] }]);
    const { data: taxes } = await db.from("taxes").select("name, rate_bps, kind").eq("org_id", orgId).order("rate_bps");
    expect(taxes!.map((t) => t.rate_bps).sort()).toEqual([0, 0, 1600]);
    const { data: tables } = await db.from("dining_tables").select("name").eq("org_id", orgId).order("sort_order");
    expect(tables!.map((t) => t.name)).toEqual(["Mesa 1", "Mesa 2", "Barra"]);
  });

  it("no crea empleados, PIN, propinas, checador, ventas, equipos ni cuentas de prueba", async () => {
    for (const t of ["staff_members", "shift_schedule_slots", "tip_areas", "orders", "shifts", "time_entries", "devices", "categories", "products", "promotions"]) {
      expect(await count(t, orgId), t).toBe(0);
    }
    expect(await count("memberships", orgId)).toBe(1);
    expect(await testAccounts()).toBe(testAccountsBefore);
    // La dueña entra con su correo y contraseña (cuenta confirmada).
    const { data } = await db.auth.admin.getUserById(userIds[0]);
    expect(data.user?.email).toBe(base.ownerEmail.toLowerCase());
    expect(data.user?.email_confirmed_at).toBeTruthy();
    expect(data.user?.app_metadata?.staff).toBeUndefined();
  });

  it("es idempotente: otra corrida no crea nada y lo dice", async () => {
    const before = await Promise.all(TABLES.map((t) => count(t, orgId)));
    const r = await seedProduction({ env, input: base, options: { catalog: "vacio", photos: false }, ...quiet });
    expect(r).toMatchObject({ orgId, created: false, ownerCreated: false, tablesCreated: 0 });
    expect(await Promise.all(TABLES.map((t) => count(t, orgId)))).toEqual(before);
  }, 60_000);

  it("con la contraseña equivocada para una dueña existente: falla sin crear nada", async () => {
    const other = { ...base, orgName: `${base.orgName} B`, ownerPassword: password() };
    await expect(seedProduction({ env, input: other, options: { catalog: "vacio", photos: false }, ...quiet })).rejects.toThrow(
      /sesión|contraseña/i,
    );
    const { data } = await db.from("orgs").select("id").eq("name", other.orgName);
    expect(data).toEqual([]);
  });

  it("--simular no escribe nada", async () => {
    const dry = input();
    const r = await seedProduction({ env, input: dry, options: { catalog: "marykekas", photos: false, dryRun: true }, ...quiet });
    expect(r.dryRun).toBe(true);
    const { data } = await db.from("orgs").select("id").eq("name", dry.orgName);
    expect(data).toEqual([]);
    const users = await db.auth.admin.listUsers({ perPage: 200 });
    expect(users.data.users.some((u) => u.email === dry.ownerEmail)).toBe(false);
  });

  it("se niega con una URL en la nube sin --confirmo, sin conectarse", async () => {
    await expect(
      seedProduction({ env: { ...env, url: "https://abcd.supabase.co" }, input: input(), options: { catalog: "vacio", photos: false }, ...quiet }),
    ).rejects.toThrow(/--confirmo/);
  });
});

describe("seed de producción (zona y catálogo de Mary Kekas)", () => {
  let orgB = "";
  let inB: ProductionInput;

  beforeAll(async () => {
    inB = input({ timezone: "America/Mexico_City", tables: [] });
    const r = await seedProduction({ env, input: inB, options: { catalog: "marykekas", photos: false }, ...quiet });
    orgB = r.orgId;
    orgIds.push(orgB);
    userIds.push(r.ownerId);
  }, 120_000);

  it("fija la zona horaria pedida en la sucursal", async () => {
    const { data } = await db.from("branches").select("timezone").eq("org_id", orgB);
    expect(data).toEqual([{ timezone: "America/Mexico_City" }]);
  });

  it("carga el catálogo sin fotos, sin personas ni mesas, con los productos activos", async () => {
    expect(await count("categories", orgB)).toBe(4);
    expect(await count("products", orgB)).toBe(9);
    expect(await count("promotions", orgB)).toBe(2);
    expect(await count("dining_tables", orgB)).toBe(0);
    expect(await count("staff_members", orgB)).toBe(0);
    expect(await count("memberships", orgB)).toBe(1);
    const prods = await listProducts({ db, orgId: orgB });
    if (!prods.ok) throw new Error(prods.error);
    expect(prods.data.every((p) => p.active && p.image_path === null)).toBe(true);
  });

  it("volver a correrlo no duplica ni deshace ediciones de la dueña", async () => {
    const ctx = { db, orgId: orgB };
    const prods = await listProducts(ctx);
    if (!prods.ok) throw new Error(prods.error);
    const quesadilla = prods.data.find((p) => p.name === "Quesadilla")!;
    const refresco = prods.data.find((p) => p.name === "Refrescos Coca")!;
    const detail = await getProduct(ctx, quesadilla.id);
    if (!detail.ok) throw new Error(detail.error);
    const edited = detail.data.section_prices.map((s) => ({ groupId: s.group_id, sectionId: s.section_id, priceCents: s.price_cents + 500 }));
    expect((await setSectionPrices(ctx, quesadilla.id, edited)).ok).toBe(true);
    expect((await setProductActive(ctx, refresco.id, false)).ok).toBe(true);

    const counts = async () => Promise.all(TABLES.map((t) => count(t, orgB)));
    const before = await counts();
    const r = await seedProduction({ env, input: inB, options: { catalog: "marykekas", photos: false }, ...quiet });
    expect(r).toMatchObject({ orgId: orgB, created: false });
    expect(r.catalog).toMatchObject({ categoriesCreated: 0, productsCreated: 0, promotionsCreated: 0 });
    expect(await counts()).toEqual(before);

    const after = await getProduct(ctx, quesadilla.id);
    if (!after.ok) throw new Error(after.error);
    expect(after.data.section_prices.map((s) => s.price_cents).sort()).toEqual(edited.map((s) => s.priceCents).sort());
    const again = await listProducts(ctx);
    if (!again.ok) throw new Error(again.error);
    expect(again.data.find((p) => p.id === refresco.id)!.active).toBe(false);
  }, 120_000);
});
