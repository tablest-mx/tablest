import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashClockPin, hashPin } from "@/lib/auth/pin";
import { getKitchenMode } from "@/lib/kitchen/config";
import { priceLine } from "@/lib/catalog/pricing";
import { createCategory, listCategories } from "@/lib/catalog/service-core";
import { listGroups } from "@/lib/catalog/service-options";
import { getProduct, listProducts } from "@/lib/catalog/service-products";
import { listPromotions } from "@/lib/catalog/service-promotions";
import { assertLocalSupabaseUrl, seedMaryKekas, type SeedEnv } from "../../scripts/seed/marykekas";
import { adminClient, cleanup, createUser, type TestUser } from "./helpers";
import { loadLocalEnv } from "./helpers/local-env";

const local = loadLocalEnv();
const email = `seed-owner-${randomUUID()}@test.local`;
const env: SeedEnv = {
  url: local.url,
  anonKey: local.anonKey,
  serviceRoleKey: local.serviceRoleKey,
  ownerEmail: email,
  ownerPassword: randomUUID(),
};
const quiet = { log: () => {} };

let png: Buffer;
let orgId = "";
let cashier: TestUser;
const orgIds: string[] = [];
const userIds: string[] = [];

function must<T>(r: { ok: boolean; data?: T }): T {
  expect(r.ok).toBe(true);
  return r.data as T;
}

const ctxOf = () => ({ db: adminClient(), orgId });

async function userIdOf(mail: string): Promise<string> {
  const u = await adminClient().auth.admin.listUsers({ perPage: 200 });
  return u.data.users.find((x) => x.email === mail)!.id;
}

beforeAll(async () => {
  png = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#cc3333" } })
    .png()
    .toBuffer();
  const first = await seedMaryKekas({ env, fetchImage: async () => png, ...quiet });
  orgId = first.orgId;
  expect(first.created).toBe(true);
  orgIds.push(orgId);
  userIds.push(await userIdOf(email));
  cashier = await createUser("cashier");
  userIds.push(cashier.userId);
  await adminClient()
    .from("memberships")
    .insert({ org_id: orgId, user_id: cashier.userId, role: "cashier", display_name: "Caja" });
}, 120_000);

afterAll(async () => {
  const db = adminClient();
  const files = await db.storage.from("catalog").list(orgId);
  if (files.data?.length) await db.storage.from("catalog").remove(files.data.map((f) => `${orgId}/${f.name}`));
  // Cuentas de empleados y gerente que creó el seed: se borran junto con las del dueño.
  const mem = await db.from("memberships").select("user_id").in("org_id", orgIds);
  const extra = (mem.data ?? []).map((m: { user_id: string }) => m.user_id).filter((u) => !userIds.includes(u));
  await cleanup(orgIds, [...userIds, ...extra]);
});

describe("seed de Mary Kekas", () => {
  it("crea 4 categorías, 6 productos de comida y 3 bebidas", async () => {
    const ctx = ctxOf();
    const cats = must(await listCategories(ctx));
    expect(cats.map((c) => c.name)).toEqual([
      "Quesarinas y Tostadas",
      "Pambazos y Huaraches",
      "Sopes y Quesadillas",
      "Bebidas",
    ]);
    const prods = must(await listProducts(ctx));
    const bebidas = cats.find((c) => c.name === "Bebidas")!.id;
    expect(prods).toHaveLength(9);
    expect(prods.filter((p) => p.category_id === bebidas)).toHaveLength(3);
    expect(prods.every((p) => p.active)).toBe(true);
    expect(prods.filter((p) => p.category_id !== bebidas).every((p) => p.image_path?.startsWith(`${orgId}/`))).toBe(true);
  });

  it("el grupo Guisado tiene 4 secciones y 15 opciones; Guisado extra y Complementos extra", async () => {
    const groups = must(await listGroups(ctxOf()));
    const g = groups.find((x) => x.name === "Guisado")!;
    expect([g.min_select, g.max_select]).toEqual([1, 1]);
    expect(g.sections.map((s) => s.name)).toEqual(["Negra", "Roja", "Naranja", "Verde"]);
    expect(g.modifiers).toHaveLength(15);
    const extra = groups.find((x) => x.name === "Guisado extra")!;
    expect([extra.min_select, extra.max_select, extra.sections.length, extra.modifiers.length]).toEqual([0, 10, 4, 15]);
    const comp = groups.find((x) => x.name === "Complementos extra")!;
    expect([comp.min_select, comp.max_select, comp.sections.length]).toEqual([0, 5, 0]);
    expect(comp.modifiers.map((m) => m.price_cents)).toEqual([800, 800, 800, 800, 800]);
  });

  it("los precios coinciden con el apéndice (quesadilla verde 4000, pambazo negra 7500, bebida 3500)", async () => {
    const ctx = ctxOf();
    const prods = must(await listProducts(ctx));
    const guisado = must(await listGroups(ctx)).find((x) => x.name === "Guisado")!;
    const sec = (n: string) => guisado.sections.find((s) => s.name === n)!.id;
    const pricing = async (name: string) => {
      const d = must(await getProduct(ctx, prods.find((p) => p.name === name)!.id));
      return {
        baseCents: d.base_price_cents,
        sectionPrices: Object.fromEntries(d.section_prices.map((x) => [x.section_id, x.price_cents])),
      };
    };
    expect(priceLine(await pricing("Quesadilla"), [{ sectionId: sec("Verde"), priceCents: 0 }])).toBe(4000);
    expect(priceLine(await pricing("Pambazo"), [{ sectionId: sec("Negra"), priceCents: 0 }])).toBe(7500);
    expect(priceLine(await pricing("Jugos Boing!"), [])).toBe(3500);
  });

  it("existen las dos promociones con sus días y objetivos", async () => {
    const ctx = ctxOf();
    const promos = must(await listPromotions(ctx));
    const prods = must(await listProducts(ctx));
    const verde = must(await listGroups(ctx))
      .find((x) => x.name === "Guisado")!
      .sections.find((s) => s.name === "Verde")!;
    expect(promos).toHaveLength(2);
    const p1 = promos.find((p) => p.name === "3x2 en pambazos tradicionales")!;
    expect([p1.kind, p1.buy_qty, p1.pay_qty, [...p1.days_of_week].sort()]).toEqual(["x_for_y", 3, 2, [3, 4]]);
    expect(p1.targets).toEqual([
      expect.objectContaining({ product_id: prods.find((p) => p.name === "Pambazo")!.id, section_id: null }),
    ]);
    const p2 = promos.find((p) => p.name === "3x$100 en quesadillas sección verde")!;
    expect([p2.kind, p2.qty, p2.price_cents, [...p2.days_of_week].sort()]).toEqual(["n_for_price", 3, 10000, [2, 3]]);
    expect(p2.targets).toEqual([
      expect.objectContaining({ product_id: prods.find((p) => p.name === "Quesadilla")!.id, section_id: verde.id }),
    ]);
  });

  it("correrlo dos veces no duplica nada y created es false", async () => {
    const count = async (t: string) =>
      (await adminClient().from(t).select("*", { count: "exact", head: true }).eq("org_id", orgId)).count;
    const tables = [
      "categories",
      "products",
      "modifier_groups",
      "modifier_sections",
      "modifiers",
      "product_modifier_groups",
      "product_section_prices",
      "promotions",
      "promotion_targets",
      "dining_tables",
      "memberships",
      "tip_areas",
      "staff_members",
      "shift_schedule_slots",
    ];
    const before = await Promise.all(tables.map(count));
    const second = await seedMaryKekas({ env, fetchImage: async () => png, ...quiet });
    expect(second.orgId).toBe(orgId);
    expect(second.created).toBe(false);
    expect(second.imagesUploaded).toBe(0);
    expect(await Promise.all(tables.map(count))).toEqual(before);
    expect(before.slice(0, 5)).toEqual([4, 9, 3, 8, 35]);
    expect(before[9]).toBe(7);
    // dueño + cajero de prueba del test + Cajero Uno + Mesero Uno + Cocinero Uno + Gerente Uno
    expect(before[10]).toBe(6);
    expect(before[11]).toBe(3);
    // Ana y Cajero Uno, con 5 turnos cada uno.
    expect(before[12]).toBe(2);
    expect(before[13]).toBe(10);
  }, 120_000);

  it("crea las mesas Mesa 1 a Mesa 6 y Barra, en orden y activas", async () => {
    const { data } = await adminClient()
      .from("dining_tables")
      .select("name, active, sort_order")
      .eq("org_id", orgId)
      .order("sort_order");
    expect(data!.map((t) => t.name)).toEqual(["Mesa 1", "Mesa 2", "Mesa 3", "Mesa 4", "Mesa 5", "Mesa 6", "Barra"]);
    expect(data!.every((t) => t.active)).toBe(true);
  });

  it("crea cajero, mesero y gerente de prueba con su PIN y las propinas por defecto", async () => {
    const db = adminClient();
    const { data: members } = await db
      .from("memberships")
      .select("id, role, display_name, pin_hash, pin_length, tip_area_id")
      .eq("org_id", orgId);
    const byName = (n: string) => members!.find((m) => m.display_name === n)!;
    const cajero = byName("Cajero Uno");
    const mesero = byName("Mesero Uno");
    const gerente = byName("Gerente Uno");
    const cocinero = byName("Cocinero Uno");
    expect([cajero.role, cajero.pin_length, mesero.role, mesero.pin_length, gerente.role]).toEqual([
      "cashier",
      5,
      "waiter",
      5,
      "manager",
    ]);
    // PIN de entrada de 5 dígitos: desde la 0056 los PIN nuevos no admiten 4.
    expect([cocinero.role, cocinero.pin_length]).toEqual(["cook", 5]);
    expect(cajero.pin_hash).not.toBeNull();
    expect(mesero.pin_hash).not.toBeNull();
    expect(cocinero.pin_hash).toBe(await hashPin(orgId, "33333"));
    // PIN de autorización de 6 dígitos para el gerente y para el dueño.
    expect(gerente.pin_hash).not.toBeNull();
    expect(gerente.pin_length).toBe(6);
    const owner = members!.find((m) => m.role === "owner")!;
    expect([owner.pin_hash === null, owner.pin_length]).toEqual([false, 6]);

    const { data: cfg } = await db.from("tip_settings").select("mode").eq("org_id", orgId).single();
    expect(cfg!.mode).toBe("staff");
    const { data: areas } = await db
      .from("tip_areas")
      .select("id, name, share_bps, active")
      .eq("org_id", orgId)
      .order("sort_order");
    expect(areas!.map((a) => [a.name, a.share_bps, a.active])).toEqual([
      ["Servicio", 6000, true],
      ["Cocina", 3000, true],
      ["Caja", 1000, true],
    ]);
    expect(mesero.tip_area_id).toBe(areas!.find((a) => a.name === "Servicio")!.id);
    expect(cajero.tip_area_id).toBe(areas!.find((a) => a.name === "Caja")!.id);
    expect(cocinero.tip_area_id).toBe(areas!.find((a) => a.name === "Cocina")!.id);
  });

  it("el cocinero de prueba existe una sola vez y la cocina usa la impresora por defecto", async () => {
    const db = adminClient();
    const { data } = await db.from("memberships").select("id").eq("org_id", orgId).eq("role", "cook");
    expect(data).toHaveLength(1);
    // Sin fila en kitchen_settings: la modalidad vigente es `printer` (la comanda se imprime).
    expect(must(await getKitchenMode({ db, orgId }))).toBe("printer");
  });

  it("da de alta a Ana (sin cuenta) y a Cajero Uno (enlazado) con PIN de checada y turnos de lunes a viernes", async () => {
    const db = adminClient();
    const { data: staff } = await db
      .from("staff_members")
      .select("id, name, role_title, membership_id, active, clock_pin_hash")
      .eq("org_id", orgId)
      .order("name");
    expect(staff!.map((p) => [p.name, p.role_title, p.active])).toEqual([
      ["Ana", "Cocina", true],
      ["Cajero Uno", "Caja", true],
    ]);
    const { data: cajero } = await db
      .from("memberships")
      .select("id")
      .eq("org_id", orgId)
      .eq("display_name", "Cajero Uno")
      .single();
    expect(staff![0].membership_id).toBeNull();
    expect(staff![1].membership_id).toBe(cajero!.id);
    expect(staff![0].clock_pin_hash).toBe(await hashClockPin(orgId, "4321"));
    expect(staff![1].clock_pin_hash).toBe(await hashClockPin(orgId, "5111"));
    const { data: slots } = await db
      .from("shift_schedule_slots")
      .select("work_date, starts_at, ends_at, is_rest")
      .eq("org_id", orgId)
      .eq("staff_id", staff![0].id)
      .order("work_date");
    expect(slots).toHaveLength(5);
    expect(slots!.every((x) => x.starts_at.startsWith("09:00") && x.ends_at.startsWith("17:00") && !x.is_rest)).toBe(true);
    const days = slots!.map((x) => new Date(`${x.work_date}T00:00:00Z`).getUTCDay());
    expect(days).toEqual([1, 2, 3, 4, 5]);
  });

  it("la sucursal usa la zona horaria America/Cancun", async () => {
    const { data } = await adminClient().from("branches").select("timezone").eq("org_id", orgId);
    expect(data!.map((b) => b.timezone)).toEqual(["America/Cancun"]);
  });

  it("la guardia rechaza URLs de Supabase que no son locales", () => {
    const bad = [
      "https://abc.supabase.co",
      "http://localhost.evil.com",
      "http://127.0.0.1.evil.com:54321",
      "http://evil.com/?host=localhost",
      "http://localhost@evil.com",
      "",
      "no es url",
    ];
    for (const url of bad) expect(() => assertLocalSupabaseUrl(url), url).toThrow();
    expect(() => assertLocalSupabaseUrl("http://127.0.0.1:54321")).not.toThrow();
    expect(() => assertLocalSupabaseUrl("http://localhost:54321")).not.toThrow();
    expect(() => assertLocalSupabaseUrl("http://[::1]:54321")).not.toThrow();
    // El hostname se normaliza a minúsculas.
    expect(() => assertLocalSupabaseUrl("HTTP://LOCALHOST:54321")).not.toThrow();
    // Con punto final ("localhost.") no es el hostname exacto: se rechaza (más seguro).
    expect(() => assertLocalSupabaseUrl("http://localhost.:54321")).toThrow();
  });

  it("seedMaryKekas se niega a correr con una URL no local", async () => {
    await expect(
      seedMaryKekas({ env: { ...env, url: "https://abc.supabase.co" }, fetchImage: async () => png, ...quiet }),
    ).rejects.toThrow(/local/);
  });

  it("si fetchImage devuelve null el elemento queda sin foto y el seed termina bien", async () => {
    const ownerEmail = `seed-owner-${randomUUID()}@test.local`;
    const r = await seedMaryKekas({ env: { ...env, ownerEmail }, fetchImage: async () => null, ...quiet });
    orgIds.push(r.orgId);
    userIds.push(await userIdOf(ownerEmail));
    expect(r.imagesUploaded).toBe(0);
    expect(r.imagesSkipped).toBe(10);
    const ctx = { db: adminClient(), orgId: r.orgId };
    const prods = must(await listProducts(ctx));
    expect(prods).toHaveLength(9);
    expect(prods.every((p) => p.image_path === null)).toBe(true);
    expect(must(await listCategories(ctx)).every((c) => c.image_path === null)).toBe(true);
  }, 120_000);

  it("el dueño de prueba puede leer el catálogo y un cajero no puede editarlo", async () => {
    const owner = createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const s = await owner.auth.signInWithPassword({ email, password: env.ownerPassword });
    expect(s.error).toBeNull();
    expect(must(await listProducts({ db: owner, orgId }))).toHaveLength(9);

    const denied = await createCategory({ db: cashier.client, orgId }, { name: "Intrusa" });
    expect(denied.ok).toBe(false);
    const { data } = await adminClient().from("categories").select("id").eq("org_id", orgId).eq("name", "Intrusa");
    expect(data).toEqual([]);
  });
});
