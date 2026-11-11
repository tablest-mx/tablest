import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";

/** Servicio y acciones de promociones contra Supabase local con sesiones reales. */

const sess = vi.hoisted(() => ({ session: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({
  createServerClient: async () => sess.session,
}));
vi.mock("@/lib/auth/session", () => ({ readDevice: async () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { createCategory, listTaxes, type CatalogCtx } from "@/lib/catalog/service-core";
import { createGroup, createSection } from "@/lib/catalog/service-options";
import {
  createPromotion,
  listPromotions,
  setPromotionActive,
  setPromotionTargets,
  updatePromotion,
} from "@/lib/catalog/service-promotions";
import { createProduct, setProductGroups } from "@/lib/catalog/service-products";
import {
  createPromotionAction,
  setPromotionTargetsAction,
  updatePromotionAction,
} from "@/app/catalog/actions";

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: TestUser;
const orgIds: string[] = [];
const userIds: string[] = [];

const ctxOf = (o: OrgWithOwner): CatalogCtx => ({ db: o.client, orgId: o.orgId });

function data<T>(r: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(`esperaba ok, llegó ${r.error}`);
  return r.data;
}

beforeAll(async () => {
  a = await createOrgWithOwner("Promos A");
  b = await createOrgWithOwner("Promos B");
  cashier = await createUser("cashier");
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId, cashier.userId);
  const { error } = await adminClient()
    .from("memberships")
    .insert({ org_id: a.orgId, user_id: cashier.userId, role: "cashier", display_name: "Caja" });
  if (error) throw new Error(error.message);
});

afterAll(async () => {
  await cleanup(orgIds, userIds);
});

beforeEach(() => {
  sess.session = a.client;
});

async function menu(org: OrgWithOwner) {
  const ctx = ctxOf(org);
  const category = data(await createCategory(ctx, { name: "Antojitos" }));
  const tax = data(await listTaxes(ctx))[0];
  const group = data(await createGroup(ctx, { name: "Guisado", minSelect: 1, maxSelect: 1 }));
  const verde = data(await createSection(ctx, { groupId: group.id, name: "Verde" }));
  const mk = async (name: string) =>
    data(await createProduct(ctx, { categoryId: category.id, taxId: tax.id, name }));
  const pambazo = await mk("Pambazo");
  const quesadilla = await mk("Quesadilla");
  data(await setProductGroups(ctx, quesadilla.id, [group.id]));
  return { ctx, group, verde, pambazo, quesadilla, mk };
}

const threeForTwo = {
  name: "3x2 de pambazos",
  kind: "x_for_y" as const,
  buyQty: 3,
  payQty: 2,
  daysOfWeek: [3, 4],
};

async function promoCount(orgId: string) {
  const { count } = await adminClient()
    .from("promotions")
    .select("id", { count: "exact", head: true })
    .eq("org_id", orgId);
  return count ?? 0;
}

describe("crear promociones", () => {
  it("crear el 3x2 de pambazos de miércoles y jueves", async () => {
    const m = await menu(a);
    const p = data(
      await createPromotion(m.ctx, threeForTwo, [{ productId: m.pambazo.id, sectionId: null }]),
    );
    expect(p).toMatchObject({
      name: "3x2 de pambazos",
      kind: "x_for_y",
      buy_qty: 3,
      pay_qty: 2,
      qty: null,
      price_cents: null,
      days_of_week: [3, 4],
      time_from: null,
      active: true,
      combinable: false,
      priority: 0,
    });
    expect(p.targets).toHaveLength(1);
    expect(p.targets[0]).toMatchObject({ product_id: m.pambazo.id, section_id: null });
    expect(data(await listPromotions(m.ctx)).find((x) => x.id === p.id)?.targets).toHaveLength(1);
  });

  it("crear 3 por $100 en quesadillas de sección verde con objetivo de sección", async () => {
    const m = await menu(a);
    const p = data(
      await createPromotion(
        m.ctx,
        {
          name: "3 por $100 verde",
          kind: "n_for_price",
          qty: 3,
          priceCents: 10000,
          daysOfWeek: [2, 3],
          timeFrom: "09:00",
          timeTo: "17:30",
          validFrom: "2026-11-01",
          validTo: "2026-12-31",
          priority: 5,
          combinable: true,
        },
        [{ productId: m.quesadilla.id, sectionId: m.verde.id }],
      ),
    );
    expect(p).toMatchObject({
      kind: "n_for_price",
      qty: 3,
      price_cents: 10000,
      buy_qty: null,
      pay_qty: null,
      days_of_week: [2, 3],
      valid_from: "2026-11-01",
      valid_to: "2026-12-31",
      priority: 5,
      combinable: true,
    });
    expect(p.time_from).toBe("09:00");
    expect(p.time_to).toBe("17:30");
    expect(p.targets[0]).toMatchObject({ product_id: m.quesadilla.id, section_id: m.verde.id });
  });

  it("combinaciones inválidas devuelven invalid sin escribir", async () => {
    const m = await menu(a);
    const before = await promoCount(a.orgId);
    const t = [{ productId: m.pambazo.id, sectionId: null }];
    const bad: Record<string, unknown>[] = [
      { ...threeForTwo, daysOfWeek: [] },
      { ...threeForTwo, daysOfWeek: undefined },
      { ...threeForTwo, daysOfWeek: [0, 8] },
      { ...threeForTwo, daysOfWeek: [3, 3] },
      { ...threeForTwo, timeFrom: "18:00", timeTo: "09:00" },
      { ...threeForTwo, timeFrom: "09:00" },
      { ...threeForTwo, buyQty: 2, payQty: 2 },
      { ...threeForTwo, buyQty: 3, payQty: 3 },
      { ...threeForTwo, qty: 3, priceCents: 100 },
      { ...threeForTwo, validFrom: "2026-12-31", validTo: "2026-01-01" },
      { ...threeForTwo, name: "  " },
      { ...threeForTwo, kind: "otro" },
      { ...threeForTwo, priority: 1.5 },
    ];
    for (const input of bad) {
      expect(await createPromotion(m.ctx, input as never, t)).toEqual({ ok: false, error: "invalid" });
    }
    expect(await promoCount(a.orgId)).toBe(before);
  });

  it("un objetivo con sección que el producto no ofrece, o con producto de otro negocio, es invalid", async () => {
    const m = await menu(a);
    const before = await promoCount(a.orgId);
    // El pambazo no tiene el grupo Guisado.
    expect(
      await createPromotion(m.ctx, threeForTwo, [{ productId: m.pambazo.id, sectionId: m.verde.id }]),
    ).toEqual({ ok: false, error: "invalid" });
    const other = await menu(b);
    expect(
      await createPromotion(m.ctx, threeForTwo, [{ productId: other.pambazo.id, sectionId: null }]),
    ).toEqual({ ok: false, error: "invalid" });
    expect(
      await createPromotion(m.ctx, threeForTwo, [{ productId: crypto.randomUUID(), sectionId: null }]),
    ).toEqual({ ok: false, error: "invalid" });
    // Sección de otro negocio sobre un producto propio.
    expect(
      await createPromotion(m.ctx, threeForTwo, [{ productId: m.quesadilla.id, sectionId: other.verde.id }]),
    ).toEqual({ ok: false, error: "invalid" });
    expect(await promoCount(a.orgId)).toBe(before);
  });

  it("objetivos repetidos son conflict y no dejan promoción a medias", async () => {
    const m = await menu(a);
    const before = await promoCount(a.orgId);
    const dup = { productId: m.pambazo.id, sectionId: null };
    expect(await createPromotion(m.ctx, threeForTwo, [dup, dup])).toEqual({ ok: false, error: "conflict" });
    expect(await promoCount(a.orgId)).toBe(before);
  });

  it("si fallan los objetivos tras insertar la promoción, se deshace la promoción", async () => {
    const m = await menu(a);
    const before = await promoCount(a.orgId);
    // Un cliente cuyo INSERT de objetivos falla (la validación previa ya pasó).
    const real = m.ctx.db;
    const failing = new Proxy(real, {
      get(target, prop, recv) {
        if (prop === "from") {
          return (table: string) => {
            const q = target.from(table);
            if (table !== "promotion_targets") return q;
            return new Proxy(q, {
              get(t2, p2, r2) {
                if (p2 === "insert") {
                  return () => Promise.resolve({ data: null, error: { code: "23505", message: "dup" } });
                }
                return Reflect.get(t2, p2, r2);
              },
            });
          };
        }
        return Reflect.get(target, prop, recv);
      },
    });
    const r = await createPromotion({ db: failing as typeof real, orgId: a.orgId }, threeForTwo, [
      { productId: m.pambazo.id, sectionId: null },
    ]);
    expect(r).toEqual({ ok: false, error: "conflict" });
    expect(await promoCount(a.orgId)).toBe(before);
  });
});

describe("editar promociones", () => {
  it("las horas hacen ida y vuelta: lo que devuelve la lista vuelve a entrar a updatePromotion", async () => {
    const m = await menu(a);
    const p = data(
      await createPromotion(
        m.ctx,
        { ...threeForTwo, timeFrom: "09:00", timeTo: "17:30" },
        [{ productId: m.pambazo.id, sectionId: null }],
      ),
    );
    const listed = data(await listPromotions(m.ctx)).find((x) => x.id === p.id)!;
    expect([listed.time_from, listed.time_to]).toEqual(["09:00", "17:30"]);
    const back = data(
      await updatePromotion(m.ctx, p.id, {
        name: listed.name,
        timeFrom: listed.time_from,
        timeTo: listed.time_to,
        daysOfWeek: listed.days_of_week,
      }),
    );
    expect([back.time_from, back.time_to]).toEqual(["09:00", "17:30"]);
    const off = data(await setPromotionActive(m.ctx, p.id, false));
    expect([off.time_from, off.time_to]).toEqual(["09:00", "17:30"]);
  });

  it("setPromotionTargets con un producto de otro negocio es invalid y no cambia los objetivos", async () => {
    const m = await menu(a);
    const other = await menu(b);
    const p = data(await createPromotion(m.ctx, threeForTwo, [{ productId: m.pambazo.id, sectionId: null }]));
    expect(await setPromotionTargets(m.ctx, p.id, [{ productId: other.pambazo.id, sectionId: null }])).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(data(await listPromotions(m.ctx)).find((x) => x.id === p.id)?.targets).toHaveLength(1);
  });

  it("cambiar el tipo anula los campos del otro tipo en la misma sentencia", async () => {
    const m = await menu(a);
    const p = data(await createPromotion(m.ctx, threeForTwo, [{ productId: m.pambazo.id, sectionId: null }]));
    const u = data(await updatePromotion(m.ctx, p.id, { kind: "n_for_price", qty: 3, priceCents: 10000 }));
    expect(u).toMatchObject({ kind: "n_for_price", qty: 3, price_cents: 10000, buy_qty: null, pay_qty: null });
    // Sin los campos del tipo nuevo, el cambio es inválido y no toca la fila.
    expect(await updatePromotion(m.ctx, p.id, { kind: "x_for_y" })).toEqual({ ok: false, error: "invalid" });
    const back = data(await updatePromotion(m.ctx, p.id, { kind: "x_for_y", buyQty: 4, payQty: 3 }));
    expect(back).toMatchObject({ kind: "x_for_y", buy_qty: 4, pay_qty: 3, qty: null, price_cents: null });
    // Parches parciales sobre el mismo tipo conservan lo demás.
    const days = data(await updatePromotion(m.ctx, p.id, { daysOfWeek: [1, 7], name: " Nueva " }));
    expect(days).toMatchObject({ name: "Nueva", days_of_week: [1, 7], buy_qty: 4, pay_qty: 3 });
    for (const bad of [{ daysOfWeek: [] }, { timeFrom: "10:00" }, { payQty: 4 }, {}]) {
      expect(await updatePromotion(m.ctx, p.id, bad)).toEqual({ ok: false, error: "invalid" });
    }
    expect(await updatePromotion(m.ctx, crypto.randomUUID(), { name: "x" })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(data(await setPromotionActive(m.ctx, p.id, false)).active).toBe(false);
  });

  it("borrar un objetivo y volver a agregarlo funciona; los inválidos no cambian nada", async () => {
    const m = await menu(a);
    const target = { productId: m.quesadilla.id, sectionId: m.verde.id };
    const p = data(await createPromotion(m.ctx, threeForTwo, [target]));
    expect(data(await setPromotionTargets(m.ctx, p.id, []))).toEqual([]);
    const again = data(await setPromotionTargets(m.ctx, p.id, [target, { productId: m.pambazo.id, sectionId: null }]));
    expect(again).toHaveLength(2);
    // Una lista inválida (sección no ofrecida) deja los objetivos como estaban.
    expect(
      await setPromotionTargets(m.ctx, p.id, [{ productId: m.pambazo.id, sectionId: m.verde.id }]),
    ).toEqual({ ok: false, error: "invalid" });
    expect(data(await listPromotions(m.ctx)).find((x) => x.id === p.id)?.targets).toHaveLength(2);
    expect(await setPromotionTargets(m.ctx, crypto.randomUUID(), [])).toEqual({ ok: false, error: "not_found" });
  });
});

describe("permisos, aislamiento y acciones", () => {
  it("un cajero no puede crear promociones", async () => {
    const m = await menu(a);
    const before = await promoCount(a.orgId);
    sess.session = cashier.client;
    expect(
      await createPromotionAction(threeForTwo, [{ productId: m.pambazo.id, sectionId: null }]),
    ).toEqual({ ok: false, error: "forbidden" });
    const direct = { db: cashier.client, orgId: a.orgId };
    expect(await createPromotion(direct, threeForTwo, [])).toEqual({ ok: false, error: "forbidden" });
    expect(await promoCount(a.orgId)).toBe(before);
  });

  it("las promociones de A son invisibles e intocables para B", async () => {
    const m = await menu(a);
    const p = data(await createPromotion(m.ctx, threeForTwo, [{ productId: m.pambazo.id, sectionId: null }]));
    const ctxB = ctxOf(b);
    expect(data(await listPromotions(ctxB)).map((x) => x.id)).not.toContain(p.id);
    expect(await updatePromotion(ctxB, p.id, { name: "Robada" })).toEqual({ ok: false, error: "not_found" });
    expect(await setPromotionActive(ctxB, p.id, false)).toEqual({ ok: false, error: "not_found" });
    expect(await setPromotionTargets(ctxB, p.id, [])).toEqual({ ok: false, error: "not_found" });
  });

  it("las acciones validan tipos, ignoran org_id/id/active y exigen días explícitos", async () => {
    const m = await menu(a);
    const t = [{ productId: m.pambazo.id, sectionId: null }];
    expect(await createPromotionAction("nope", t)).toEqual({ ok: false, error: "invalid" });
    expect(await createPromotionAction(threeForTwo, "nope")).toEqual({ ok: false, error: "invalid" });
    expect(await createPromotionAction({ ...threeForTwo, daysOfWeek: undefined }, t)).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await createPromotionAction({ ...threeForTwo, daysOfWeek: "3" }, t)).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await createPromotionAction({ ...threeForTwo, buyQty: "3" }, t)).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await createPromotionAction(threeForTwo, [{ productId: "x", sectionId: null }])).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await updatePromotionAction("no-uuid", { name: "x" })).toEqual({ ok: false, error: "invalid" });
    expect(await setPromotionTargetsAction(crypto.randomUUID(), "nope")).toEqual({
      ok: false,
      error: "invalid",
    });

    const made = data(
      await createPromotionAction(
        { ...threeForTwo, org_id: b.orgId, active: false, id: crypto.randomUUID(), timeFrom: "" },
        t,
      ),
    );
    const { data: row } = await adminClient()
      .from("promotions")
      .select("org_id, active, time_from")
      .eq("id", made.id)
      .single();
    expect(row).toEqual({ org_id: a.orgId, active: true, time_from: null });
    const patched = data(
      await updatePromotionAction(made.id, { name: "Editada", org_id: b.orgId, active: false }),
    );
    expect(patched).toMatchObject({ name: "Editada", active: true });
  });
});
