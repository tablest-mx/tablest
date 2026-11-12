import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
  await cleanup(orgIds, userIds);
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
    ];
    const before = await Promise.all(tables.map(count));
    const second = await seedMaryKekas({ env, fetchImage: async () => png, ...quiet });
    expect(second.orgId).toBe(orgId);
    expect(second.created).toBe(false);
    expect(second.imagesUploaded).toBe(0);
    expect(await Promise.all(tables.map(count))).toEqual(before);
    expect(before.slice(0, 5)).toEqual([4, 9, 3, 8, 35]);
    expect(before[9]).toBe(7);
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
