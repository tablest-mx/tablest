import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, cleanup, createOrgWithOwner, type OrgWithOwner } from "./helpers";
import { createCategory, listTaxes, type CatalogCtx } from "@/lib/catalog/service-core";
import { createProduct } from "@/lib/catalog/service-products";
import { getPromotion, listPromotions } from "@/lib/catalog/service-promotions";

/** PostgREST corta a 1000 filas por respuesta: las listas deben traerlo todo por páginas. */

let org: OrgWithOwner;
const ctx = (): CatalogCtx => ({ db: org.client, orgId: org.orgId });
const N = 1003;

beforeAll(async () => {
  org = await createOrgWithOwner("Paginación");
});
afterAll(async () => {
  await cleanup([org.orgId], [org.userId]);
});

describe("lecturas paginadas", () => {
  it("listPromotions devuelve más de 1000 promociones y 1000 objetivos; getPromotion lee los suyos", async () => {
    const c = ctx();
    const cat = await createCategory(c, { name: "Antojitos" });
    const taxes = await listTaxes(c);
    if (!cat.ok || !taxes.ok) throw new Error("preparación");
    const prod = await createProduct(c, { categoryId: cat.data.id, taxId: taxes.data[0].id, name: "Pambazo" });
    if (!prod.ok) throw new Error("producto");

    const admin = adminClient();
    const promos = Array.from({ length: N }, (_, i) => ({
      org_id: org.orgId,
      name: `Promo ${i}`,
      kind: "x_for_y",
      buy_qty: 3,
      pay_qty: 2,
      days_of_week: [1],
    }));
    const ins = await admin.from("promotions").insert(promos).select("id");
    if (ins.error) throw new Error(ins.error.message);
    const ids = (ins.data as { id: string }[]).map((r) => r.id);
    const tg = await admin
      .from("promotion_targets")
      .insert(ids.map((id) => ({ org_id: org.orgId, promotion_id: id, product_id: prod.data.id })));
    if (tg.error) throw new Error(tg.error.message);

    const all = await listPromotions(c);
    if (!all.ok) throw new Error(all.error);
    expect(all.data).toHaveLength(N);
    expect(all.data.every((p) => p.targets.length === 1)).toBe(true);
    expect(new Set(all.data.map((p) => p.id)).size).toBe(N);

    const one = await getPromotion(c, ids[N - 1]);
    expect(one.ok && one.data.targets.length).toBe(1);
  }, 60_000);
});
