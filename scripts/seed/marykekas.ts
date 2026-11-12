/**
 * Datos de prueba de Mary Kekas (solo Supabase LOCAL). Uso: `npm run seed:marykekas`.
 *
 * - Crea (si falta) al dueño de prueba con la API de administración y el negocio por el MISMO
 *   camino que la app: inicia sesión como ese dueño y llama a la función `register_org`.
 * - Todo el catálogo se crea con las MISMAS funciones de servicio que usan las pantallas,
 *   con `ctx = { db: clienteAdministrador, orgId }`.
 * - Es idempotente: cada elemento se busca por NOMBRE dentro del negocio antes de crearlo.
 * - Fotos: se bajan al correr (nunca se guardan en el repositorio), pasan por `processImage`
 *   y se suben al bucket `catalog`. Se replica aquí `uploadProcessed` de image-storage porque
 *   ese módulo es `server-only` y usa el cliente de Next; si una foto falla se avisa y se sigue.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { MAX_IMAGE_BYTES, processImage } from "../../src/lib/catalog/images";
import {
  createCategory,
  createTable,
  listBranches,
  listCategories,
  listTables,
  listTaxes,
  setCategoryImagePath,
  type CatalogCtx,
  type CatalogResult,
} from "../../src/lib/catalog/service-core";
import { createGroup, createModifier, createSection, listGroups } from "../../src/lib/catalog/service-options";
import {
  createProduct,
  getProduct,
  listProducts,
  setProductActive,
  setProductGroups,
  setProductImagePath,
  setSectionPrices,
} from "../../src/lib/catalog/service-products";
import {
  createPromotion,
  listPromotions,
  setPromotionTargets,
  type PromotionWithTargets,
} from "../../src/lib/catalog/service-promotions";
import * as D from "./marykekas.data";

// ---------------------------------------------------------------- guardia local

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** Lanza si la URL de Supabase no es de esta máquina (hostname exacto, no prefijos). */
export function assertLocalSupabaseUrl(value: string | undefined): void {
  let host: string;
  try {
    host = new URL(value ?? "").hostname;
  } catch {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL falta o no es una URL válida.");
  }
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(
      `NEXT_PUBLIC_SUPABASE_URL apunta a "${host}". El seed solo corre contra Supabase local.`,
    );
  }
}

// ------------------------------------------------------------------- entorno

export interface SeedEnv {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
  ownerEmail: string;
  ownerPassword: string;
}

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

export function loadSeedEnv(): SeedEnv {
  const file = readDotEnvLocal();
  const get = (name: string, fallback?: string) => {
    const v = process.env[name] ?? file[name] ?? fallback;
    if (!v) throw new Error(`Falta ${name} (entorno o .env.local).`);
    return v;
  };
  return {
    url: get("NEXT_PUBLIC_SUPABASE_URL"),
    anonKey: get("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    serviceRoleKey: get("SUPABASE_SERVICE_ROLE_KEY"),
    // Mismos valores de ejemplo que scripts/seed/seed.env.example (no son reales).
    ownerEmail: get("SEED_OWNER_EMAIL", "owner@marykekas.test"),
    ownerPassword: get("SEED_OWNER_PASSWORD", "marykekas-prueba-local-1"),
  };
}

// --------------------------------------------------------------- descarga

const FETCH_TIMEOUT_MS = 10_000;

/** Descarga con tiempo límite y tope de tamaño; null si falla por cualquier motivo. */
export async function defaultFetchImage(url: string): Promise<Buffer | null> {
  try {
    // redirect: "error" para que una redirección a otro host se rechace en vez de seguirse.
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok || !res.body) return null;
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > MAX_IMAGE_BYTES) return null;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > MAX_IMAGE_BYTES) return null;
      chunks.push(Buffer.from(chunk));
    }
    return size > 0 ? Buffer.concat(chunks) : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------- ayudas

function must<T>(r: CatalogResult<T>, what: string): T {
  if (!r.ok) throw new Error(`${what}: ${r.error}`);
  return r.data;
}

export interface SeedSummary {
  orgId: string;
  created: boolean;
  categories: number;
  products: number;
  groups: number;
  promotions: number;
  tables: number;
  imagesUploaded: number;
  imagesSkipped: number;
}

export async function seedMaryKekas(
  opts: { fetchImage?: (url: string) => Promise<Buffer | null>; env?: SeedEnv; log?: (m: string) => void } = {},
): Promise<SeedSummary> {
  const env = opts.env ?? loadSeedEnv();
  assertLocalSupabaseUrl(env.url);
  const fetchImage = opts.fetchImage ?? defaultFetchImage;
  const log = opts.log ?? ((m: string) => console.log(m));
  const noSession = { auth: { persistSession: false, autoRefreshToken: false } } as const;
  const admin: SupabaseClient = createClient(env.url, env.serviceRoleKey, noSession);

  // 1. Dueño de prueba.
  let ownerId: string | undefined;
  for (let page = 1; !ownerId; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`listar usuarios: ${error.message}`);
    ownerId = data.users.find((u) => u.email?.toLowerCase() === env.ownerEmail.toLowerCase())?.id;
    if (data.users.length < 200) break;
  }
  if (!ownerId) {
    const c = await admin.auth.admin.createUser({
      email: env.ownerEmail,
      password: env.ownerPassword,
      email_confirm: true,
    });
    if (c.error || !c.data.user) throw new Error(`crear dueño: ${c.error?.message ?? "sin usuario"}`);
    ownerId = c.data.user.id;
  }

  // 2. Negocio: por nombre y dueño; si falta, `register_org` como ese usuario.
  let orgId: string | undefined;
  const found = await admin.from("orgs").select("id").eq("name", D.ORG_NAME);
  if (found.error) throw new Error(`buscar negocio: ${found.error.message}`);
  const ids = (found.data ?? []).map((o: { id: string }) => o.id);
  if (ids.length > 0) {
    const mem = await admin
      .from("memberships")
      .select("org_id")
      .eq("user_id", ownerId)
      .eq("role", "owner")
      .in("org_id", ids);
    if (mem.error) throw new Error(`buscar membresía: ${mem.error.message}`);
    orgId = (mem.data ?? [])[0]?.org_id as string | undefined;
  }
  let created = false;
  if (!orgId) {
    const user = createClient(env.url, env.anonKey, noSession);
    const s = await user.auth.signInWithPassword({ email: env.ownerEmail, password: env.ownerPassword });
    if (s.error) throw new Error(`iniciar sesión del dueño de prueba: ${s.error.message}`);
    const r = await user.rpc("register_org", {
      p_org_name: D.ORG_NAME,
      p_branch_name: D.BRANCH_NAME,
      p_display_name: D.OWNER_DISPLAY_NAME,
    });
    if (r.error || typeof r.data !== "string") throw new Error(`register_org: ${r.error?.message ?? "sin id"}`);
    orgId = r.data;
    created = true;
  }
  const org: string = orgId;
  const ctx: CatalogCtx = { db: admin, orgId: org };

  // 3. Impuesto por defecto (IVA 16 %, sembrado por la base).
  const tax = must(await listTaxes(ctx), "impuestos").find((t) => t.rate_bps === 1600 && t.kind === "rate");
  if (!tax) throw new Error("el negocio no tiene IVA 16 %");

  // Fotos: nunca hacen fallar el seed.
  let imagesUploaded = 0;
  let imagesSkipped = 0;
  async function attachImage(
    kind: "product" | "category",
    id: string,
    label: string,
    url: string,
    current: string | null,
  ): Promise<void> {
    if (current) return;
    try {
      const file = await fetchImage(url);
      if (!file) throw new Error("descarga fallida");
      const { webp } = await processImage(file, "image/jpeg");
      const p = `${org}/${randomUUID()}.webp`;
      const up = await admin.storage.from("catalog").upload(p, webp, { contentType: "image/webp" });
      if (up.error) throw new Error("subida fallida");
      const set = await (kind === "product" ? setProductImagePath : setCategoryImagePath)(ctx, id, p);
      if (!set.ok) {
        await admin.storage.from("catalog").remove([p]);
        throw new Error("no se pudo guardar la ruta");
      }
      imagesUploaded++;
    } catch (e) {
      imagesSkipped++;
      log(`aviso: sin foto para ${label} (${e instanceof Error ? e.message : "error"})`);
    }
  }

  // 4. Categorías.
  const catByName = new Map(must(await listCategories(ctx), "categorías").map((c) => [c.name, c]));
  for (const c of D.CATEGORIES) {
    let row = catByName.get(c.name);
    if (!row) {
      row = must(await createCategory(ctx, { name: c.name }), `categoría ${c.name}`);
      catByName.set(c.name, row);
    }
    await attachImage("category", row.id, `categoría ${c.name}`, c.imageUrl, row.image_path ?? null);
  }

  // 5. Grupos, secciones y opciones.
  const groupsNow = must(await listGroups(ctx), "grupos");
  const groupIds: Record<keyof typeof D.GROUPS, string> = { guisado: "", guisadoExtra: "", complementos: "" };
  const sectionIds: Record<"guisado" | "guisadoExtra", Record<string, string>> = { guisado: {}, guisadoExtra: {} };
  for (const key of Object.keys(D.GROUPS) as (keyof typeof D.GROUPS)[]) {
    const def = D.GROUPS[key];
    let g = groupsNow.find((x) => x.name === def.name);
    if (!g) {
      const made = must(
        await createGroup(ctx, { name: def.name, minSelect: def.minSelect, maxSelect: def.maxSelect }),
        `grupo ${def.name}`,
      );
      g = { ...made, sections: [], modifiers: [] };
    }
    groupIds[key] = g.id;
    if (key === "complementos") {
      for (const name of D.COMPLEMENTOS) {
        if (g.modifiers.some((m) => m.name === name)) continue;
        must(
          await createModifier(ctx, { groupId: g.id, name, priceCents: D.COMPLEMENTO_PRICE_CENTS }),
          `opción ${name}`,
        );
      }
      continue;
    }
    for (const sec of D.SECTIONS) {
      let s = g.sections.find((x) => x.name === sec);
      if (!s) s = must(await createSection(ctx, { groupId: g.id, name: sec }), `sección ${sec}`);
      sectionIds[key][sec] = s.id;
      for (const name of D.GUISADOS[sec]) {
        if (g.modifiers.some((m) => m.name === name && m.section_id === s.id)) continue;
        must(await createModifier(ctx, { groupId: g.id, sectionId: s.id, name, priceCents: 0 }), `opción ${name}`);
      }
    }
  }

  // 6. Productos.
  const prodByName = new Map(must(await listProducts(ctx), "productos").map((p) => [p.name, p]));
  async function ensureProduct(name: string, categoryName: string, basePriceCents: number, imageUrl?: string) {
    let row = prodByName.get(name);
    if (!row) {
      row = must(
        await createProduct(ctx, {
          categoryId: catByName.get(categoryName)!.id,
          taxId: tax!.id,
          name,
          basePriceCents,
        }),
        `producto ${name}`,
      );
      prodByName.set(name, row);
    }
    if (imageUrl) await attachImage("product", row.id, `producto ${name}`, imageUrl, row.image_path ?? null);
    return row;
  }

  for (const p of D.FOOD_PRODUCTS) {
    const row = await ensureProduct(p.name, p.category, 0, p.imageUrl);
    must(
      await setProductGroups(ctx, row.id, [groupIds.guisado, groupIds.guisadoExtra, groupIds.complementos]),
      `grupos de ${p.name}`,
    );
    const fam = D.FAMILY_PRICES[p.family];
    const prices = (["guisado", "guisadoExtra"] as const).flatMap((key) =>
      D.SECTIONS.map((sec, i) => ({
        groupId: groupIds[key],
        sectionId: sectionIds[key][sec],
        priceCents: fam[key][i],
      })),
    );
    must(await setSectionPrices(ctx, row.id, prices), `precios de ${p.name}`);
    must(await setProductActive(ctx, row.id, true), `activar ${p.name}`);
  }
  for (const name of D.DRINKS) {
    const row = await ensureProduct(name, "Bebidas", D.DRINK_PRICE_CENTS);
    must(await setProductActive(ctx, row.id, true), `activar ${name}`);
  }

  // 7. Promociones.
  const promos: PromotionWithTargets[] = must(await listPromotions(ctx), "promociones");
  for (const p of D.PROMOTIONS) {
    const targets = p.targets.map((t) => ({
      productId: prodByName.get(t.product)!.id,
      sectionId: t.section ? sectionIds.guisado[t.section] : null,
    }));
    const existing = promos.find((x) => x.name === p.name);
    if (!existing) {
      must(
        await createPromotion(ctx, { name: p.name, ...p.input, daysOfWeek: [...p.input.daysOfWeek] }, targets),
        `promoción ${p.name}`,
      );
    } else {
      must(await setPromotionTargets(ctx, existing.id, targets), `objetivos de ${p.name}`);
    }
  }

  // 8. Mesas de la sucursal (por nombre; si ya existe no se toca).
  const branch = must(await listBranches(ctx), "sucursales").find((b) => b.name === D.BRANCH_NAME);
  if (!branch) throw new Error(`el negocio no tiene la sucursal ${D.BRANCH_NAME}`);
  const tablesNow = must(await listTables(ctx, branch.id), "mesas");
  for (const name of D.TABLE_NAMES) {
    if (tablesNow.some((t) => t.name === name)) continue;
    must(await createTable(ctx, branch.id, { name }), `mesa ${name}`);
  }

  // Comprobación final de lectura (también confirma que el catálogo es legible).
  const sample = prodByName.get("Quesadilla");
  if (sample) must(await getProduct(ctx, sample.id), "leer Quesadilla");

  return {
    orgId: org,
    created,
    categories: catByName.size,
    products: D.FOOD_PRODUCTS.length + D.DRINKS.length,
    groups: Object.keys(D.GROUPS).length,
    promotions: D.PROMOTIONS.length,
    tables: D.TABLE_NAMES.length,
    imagesUploaded,
    imagesSkipped,
  };
}

// ------------------------------------------------------------ ejecución directa

if (/marykekas\.ts$/.test(process.argv[1] ?? "")) {
  seedMaryKekas()
    .then((r) => {
      const env = loadSeedEnv();
      console.log(
        [
          `Seed de Mary Kekas (datos al ${D.DATA_DATE}, fuente ${D.SOURCE_URL})`,
          `  negocio: ${r.orgId} (${r.created ? "creado" : "ya existía"})`,
          `  dueño: ${env.ownerEmail}`,
          `  categorías: ${r.categories}, productos: ${r.products}, grupos: ${r.groups}, promociones: ${r.promotions}, mesas: ${r.tables}`,
          `  fotos subidas en esta corrida: ${r.imagesUploaded}, omitidas: ${r.imagesSkipped}`,
        ].join("\n"),
      );
    })
    .catch((e) => {
      console.error(e instanceof Error ? e.message : "el seed falló");
      process.exit(1);
    });
}
