import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";
import { loadLocalEnv } from "./helpers/local-env";

/** Bucket `catalog` y subida/borrado de imágenes contra Supabase local. */

const sess = vi.hoisted(() => ({ session: null as unknown }));

vi.mock("@/lib/supabase/server", async () => {
  const { adminClient } = await import("./helpers");
  return { createServerClient: async () => sess.session, createAdminClient: () => adminClient() };
});
vi.mock("@/lib/auth/session", () => ({ readDevice: async () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import {
  removeCategoryImage,
  removeProductImage,
  setCategoryImage,
  setProductImage,
} from "@/app/catalog/image-actions";
import { replaceImage } from "@/lib/catalog/image-flow";
import { deleteCatalogImage, uploadCatalogImage } from "@/lib/catalog/image-storage";
import { catalogImageUrl } from "@/lib/catalog/image-url";
import { createCategory, listTaxes, type CatalogCtx } from "@/lib/catalog/service-core";
import { createProduct } from "@/lib/catalog/service-products";

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: TestUser;
const orgIds: string[] = [];
const userIds: string[] = [];
const BUCKET = "catalog";

// La URL pública sale de las variables públicas; en pruebas se toman del entorno local.
vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", loadLocalEnv().url);
vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", loadLocalEnv().anonKey);

const ctxOf = (o: OrgWithOwner): CatalogCtx => ({ db: o.client, orgId: o.orgId });
function data<T>(r: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(`esperaba ok, llegó ${r.error}`);
  return r.data;
}

const png = (r = 200) =>
  sharp({ create: { width: 1200, height: 600, channels: 3, background: { r, g: 40, b: 40 } } })
    .png()
    .toBuffer();

function form(buf: Buffer | string, name = "foto.png", type = "image/png") {
  const fd = new FormData();
  fd.set("file", typeof buf === "string" ? buf : new File([new Uint8Array(buf)], name, { type }));
  return fd;
}

async function exists(path: string): Promise<boolean> {
  const { data: blob } = await adminClient().storage.from(BUCKET).download(path);
  return blob !== null;
}

async function names(orgId: string): Promise<string[]> {
  const { data: files } = await adminClient().storage.from(BUCKET).list(orgId);
  return (files ?? []).map((f) => f.name).sort();
}

async function imagePathOf(table: "products" | "categories", id: string) {
  const { data: row } = await adminClient().from(table).select("image_path").eq("id", id).single();
  return (row as { image_path: string | null }).image_path;
}

async function seedProduct(org: OrgWithOwner) {
  const ctx = ctxOf(org);
  const category = data(await createCategory(ctx, { name: `Cat ${randomUUID().slice(0, 6)}` }));
  const tax = data(await listTaxes(ctx))[0];
  const product = data(
    await createProduct(ctx, { categoryId: category.id, taxId: tax.id, name: "Taco" }),
  );
  return { category, product };
}

beforeAll(async () => {
  a = await createOrgWithOwner("Imagenes A");
  b = await createOrgWithOwner("Imagenes B");
  cashier = await createUser("cashier");
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId, cashier.userId);
  const { error } = await adminClient()
    .from("memberships")
    .insert({ org_id: a.orgId, user_id: cashier.userId, role: "cashier", display_name: "Caja" });
  if (error) throw new Error(error.message);
});

afterAll(async () => {
  const db = adminClient().storage.from(BUCKET);
  for (const id of orgIds) {
    const files = await names(id);
    if (files.length) await db.remove(files.map((f) => `${id}/${f}`));
  }
  await cleanup(orgIds, userIds);
});

beforeEach(() => {
  sess.session = a.client;
});

describe("bucket catalog", () => {
  it("existe, es público, de 5 MB y solo image/webp", async () => {
    const { data: bucket, error } = await adminClient().storage.getBucket(BUCKET);
    expect(error).toBeNull();
    expect(bucket?.public).toBe(true);
    expect(bucket?.file_size_limit).toBe(5242880);
    expect(bucket?.allowed_mime_types).toEqual(["image/webp"]);
  });

  it("el bucket rechaza otro tipo y más de 5 MB aunque se use la clave de servicio", async () => {
    const st = adminClient().storage.from(BUCKET);
    const bad = await st.upload(`${a.orgId}/${randomUUID()}.webp`, await png(), {
      contentType: "image/png",
    });
    expect(bad.error).not.toBeNull();
    const big = await st.upload(`${a.orgId}/${randomUUID()}.webp`, Buffer.alloc(5242881), {
      contentType: "image/webp",
    });
    expect(big.error).not.toBeNull();
  });

  it("un objeto guardado se descarga por la URL pública sin sesión", async () => {
    const up = data(await uploadCatalogImage(a.orgId, await png(), "image/png"));
    const url = catalogImageUrl(up.path)!;
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/webp");
    const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["webp", 800, 400]);
    await deleteCatalogImage(a.orgId, up.path);
    expect((await fetch(url)).status).toBeGreaterThanOrEqual(400);
  });

  it("solo el servidor escribe: ni el usuario (su carpeta ni la ajena) ni anon suben o borran", async () => {
    const webp = await sharp(await png()).webp().toBuffer();
    const seeded = data(await uploadCatalogImage(a.orgId, await png(), "image/png"));
    const seededB = data(await uploadCatalogImage(b.orgId, await png(), "image/png"));

    for (const [who, client] of [
      ["dueño A", a.client],
      ["cajero A", cashier.client],
      ["anon", anonClient()],
    ] as const) {
      for (const org of [a.orgId, b.orgId]) {
        const path = `${org}/${randomUUID()}.webp`;
        const up = await client.storage
          .from(BUCKET)
          .upload(path, webp, { contentType: "image/webp" });
        expect(up.error, `${who} no debe subir a ${org}`).not.toBeNull();
        expect(await exists(path)).toBe(false);
      }
      const over = await client.storage
        .from(BUCKET)
        .upload(seeded.path, webp, { contentType: "image/webp", upsert: true });
      expect(over.error, `${who} no debe reemplazar`).not.toBeNull();
      // Borrar: RLS no da error pero no borra nada.
      for (const p of [seeded.path, seededB.path]) {
        const del = await client.storage.from(BUCKET).remove([p]);
        expect(del.data ?? []).toHaveLength(0);
        expect(await exists(p)).toBe(true);
      }
      const list = await client.storage.from(BUCKET).list(a.orgId);
      expect(list.data ?? []).toHaveLength(0);
      const mv = await client.storage
        .from(BUCKET)
        .move(seeded.path, `${a.orgId}/${randomUUID()}.webp`);
      expect(mv.error).not.toBeNull();
    }
    expect(await exists(seeded.path)).toBe(true);
    await deleteCatalogImage(a.orgId, seeded.path);
    await deleteCatalogImage(b.orgId, seededB.path);
  });
});

describe("uploadCatalogImage / deleteCatalogImage", () => {
  it("la ruta es <org>/<uuid>.webp en minúsculas y relativa", async () => {
    const up = data(await uploadCatalogImage(a.orgId, await png(), "image/png"));
    expect(up.path).toMatch(new RegExp(`^${a.orgId}/[0-9a-f-]{36}\\.webp$`));
    expect(await exists(up.path)).toBe(true);
    await deleteCatalogImage(a.orgId, up.path);
  });

  it("una imagen inválida no sube nada", async () => {
    const before = await names(a.orgId);
    const r = await uploadCatalogImage(a.orgId, Buffer.from("texto"), "image/jpeg");
    expect(r).toEqual({ ok: false, error: "invalid" });
    expect(await names(a.orgId)).toEqual(before);
  });

  it("deleteCatalogImage rechaza la ruta de otro negocio y las mal formadas", async () => {
    const other = data(await uploadCatalogImage(b.orgId, await png(), "image/png"));
    await deleteCatalogImage(a.orgId, other.path);
    expect(await exists(other.path)).toBe(true);
    const mine = data(await uploadCatalogImage(a.orgId, await png(), "image/png"));
    await deleteCatalogImage(a.orgId, `${a.orgId}/../${other.path}`);
    await deleteCatalogImage(a.orgId, mine.path.toUpperCase());
    await deleteCatalogImage(a.orgId, `${a.orgId}/`);
    expect(await exists(other.path)).toBe(true);
    expect(await exists(mine.path)).toBe(true);
    await deleteCatalogImage(b.orgId, other.path);
    await deleteCatalogImage(a.orgId, mine.path);
    expect(await exists(other.path)).toBe(false);
    expect(await exists(mine.path)).toBe(false);
  });
});

describe("acciones de imagen", () => {
  it("cambiar la foto de un producto borra el archivo anterior y guarda la nueva ruta", async () => {
    const { product } = await seedProduct(a);
    const first = data(await setProductImage(product.id, form(await png(10))));
    expect(await imagePathOf("products", product.id)).toBe(first.path);
    expect(await exists(first.path)).toBe(true);

    const second = data(await setProductImage(product.id, form(await png(250))));
    expect(second.path).not.toBe(first.path);
    expect(await imagePathOf("products", product.id)).toBe(second.path);
    expect(await exists(first.path)).toBe(false);
    expect(await exists(second.path)).toBe(true);

    data(await removeProductImage(product.id));
    expect(await imagePathOf("products", product.id)).toBeNull();
    expect(await exists(second.path)).toBe(false);
  });

  it("una imagen inválida deja intactos la fila y el archivo anterior", async () => {
    const { product } = await seedProduct(a);
    const good = data(await setProductImage(product.id, form(await png())));
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"/>';
    const bad: unknown[] = [
      form(Buffer.from("texto"), "x.jpg", "image/jpeg"),
      form(Buffer.from(svg), "x.png", "image/png"),
      form(Buffer.alloc(0)),
      form(Buffer.alloc(6 * 1024 * 1024), "grande.png"),
      form("no soy un archivo"),
      new FormData(),
      "no soy un FormData",
    ];
    const before = await names(a.orgId);
    for (const fd of bad) {
      expect(await setProductImage(product.id, fd)).toEqual({ ok: false, error: "invalid" });
      expect(await imagePathOf("products", product.id)).toBe(good.path);
      expect(await exists(good.path)).toBe(true);
    }
    expect(await names(a.orgId)).toEqual(before);
    data(await removeProductImage(product.id));
  });

  it("si la actualización de la fila falla, se borra el archivo nuevo y el anterior se queda", async () => {
    const { product } = await seedProduct(a);
    const good = data(await setProductImage(product.id, form(await png())));
    const before = await names(a.orgId);
    // Cliente cuya actualización de `products` siempre falla (lecturas reales).
    const failing = {
      from: (table: string) => {
        const real = a.client.from(table);
        return new Proxy(real, {
          get: (t, p, r) =>
            p === "update"
              ? () => ({
                  eq: () => ({
                    eq: () => ({ select: async () => ({ data: null, error: { code: "XX000" } }) }),
                  }),
                })
              : Reflect.get(t, p, r),
        });
      },
    } as unknown as CatalogCtx["db"];
    const file = new File([new Uint8Array(await png(7))], "n.png", { type: "image/png" });
    const r = await replaceImage({ db: failing, orgId: a.orgId }, "product", product.id, file);
    expect(r).toEqual({ ok: false, error: "failed" });
    expect(await names(a.orgId)).toEqual(before);
    expect(await imagePathOf("products", product.id)).toBe(good.path);
    expect(await exists(good.path)).toBe(true);
    data(await removeProductImage(product.id));
  });

  it("no se puede tocar el producto de otro negocio ni con un id inventado", async () => {
    const { product } = await seedProduct(b);
    const before = await names(a.orgId);
    expect(await setProductImage(product.id, form(await png()))).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await setProductImage("no-uuid", form(await png()))).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await imagePathOf("products", product.id)).toBeNull();
    expect(await names(a.orgId)).toEqual(before);
    expect(await names(b.orgId)).toEqual([]);
  });

  it("sin catalog.manage (cajero) no se sube nada", async () => {
    const { product } = await seedProduct(a);
    const before = await names(a.orgId);
    sess.session = cashier.client;
    expect(await setProductImage(product.id, form(await png()))).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(await removeProductImage(product.id)).toEqual({ ok: false, error: "forbidden" });
    expect(await imagePathOf("products", product.id)).toBeNull();
    expect(await names(a.orgId)).toEqual(before);
  });

  it("categorías: cambiar y quitar la foto borra el archivo anterior", async () => {
    const { category } = await seedProduct(a);
    const first = data(await setCategoryImage(category.id, form(await png(10))));
    const second = data(await setCategoryImage(category.id, form(await png(90))));
    expect(await imagePathOf("categories", category.id)).toBe(second.path);
    expect(await exists(first.path)).toBe(false);
    expect(await setCategoryImage(category.id, form(Buffer.from("x")))).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await imagePathOf("categories", category.id)).toBe(second.path);
    data(await removeCategoryImage(category.id));
    expect(await imagePathOf("categories", category.id)).toBeNull();
    expect(await exists(second.path)).toBe(false);
  });
});
