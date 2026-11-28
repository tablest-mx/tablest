/**
 * Seed de PRODUCCIÓN (Table St.): `npm run seed:produccion -- [opciones]`.
 *
 * Crea, si falta, SOLO lo necesario para abrir un negocio real:
 *   - la cuenta de la dueña (correo y contraseña del ENTORNO, nunca del repositorio),
 *   - el negocio y su sucursal (por el mismo camino que la app: `register_org` con su sesión),
 *   - la zona horaria de la sucursal (America/Cancun por omisión),
 *   - comprueba los impuestos por omisión (IVA 16 %, 0 %, exento; los siembra la base),
 *   - las mesas indicadas,
 *   - opcionalmente el catálogo de Mary Kekas (`--catalogo=marykekas`, `--fotos` para bajar fotos).
 *
 * NUNCA crea empleados, PIN (de caja, de autorización ni de checada), propinas, horarios, equipos
 * ni ventas: eso lo da de alta la dueña en las pantallas. No importa `marykekas.data.ts`.
 *
 * Protecciones: se niega con correos de prueba o reservados y con contraseñas débiles o por
 * omisión; contra Supabase en la nube exige `--confirmo=<host exacto del proyecto>`; `--simular`
 * valida y muestra el plan sin conectarse. Es idempotente: busca por nombre y SOLO crea lo que
 * falta; lo que ya existe (precios, productos desactivados, promociones) no se toca. Imprime qué
 * hizo sin secretos (nunca la contraseña ni las claves).
 *
 * Entorno:
 *   NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
 *     (del entorno o de .env.local)
 *   SEED_PROD_ORG_NAME, SEED_PROD_OWNER_EMAIL, SEED_PROD_OWNER_PASSWORD, SEED_PROD_OWNER_NAME
 *     (obligatorias, solo del entorno)
 *   SEED_PROD_BRANCH_NAME (Matriz), SEED_PROD_TIMEZONE (America/Cancun),
 *   SEED_PROD_TABLES ("Mesa 1,Mesa 2,Barra"; o `--mesas=...`)
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { processImage } from "../../src/lib/catalog/images";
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
import { createPromotion, listPromotions } from "../../src/lib/catalog/service-promotions";
import { STAFF_EMAIL_DOMAIN } from "../../src/config/app";
import * as C from "./catalogo.marykekas";
import { defaultFetchImage, LOCAL_HOSTS, readDotEnvLocal } from "./shared";

// ------------------------------------------------------------------ tipos

export interface ProductionEnv {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
}

export interface ProductionInput {
  orgName: string;
  branchName: string;
  timezone: string;
  ownerEmail: string;
  ownerPassword: string;
  ownerName: string;
  tables: string[];
}

export interface ProductionOptions {
  catalog: "vacio" | "marykekas";
  photos: boolean;
  dryRun?: boolean;
  /** Host exacto del proyecto en la nube (`--confirmo=<host>`). */
  confirm?: string;
  /** Mesas de `--mesas=` (sustituyen a SEED_PROD_TABLES). */
  tables?: string[];
}

export interface ProductionSummary {
  dryRun: boolean;
  target: string;
  orgId: string;
  ownerId: string;
  created: boolean;
  ownerCreated: boolean;
  timezone: string;
  timezoneChanged: boolean;
  taxes: number;
  tablesCreated: number;
  tablesTotal: number;
  catalog: {
    mode: "vacio" | "marykekas";
    categoriesCreated: number;
    productsCreated: number;
    productsConfigured: number;
    groupsCreated: number;
    promotionsCreated: number;
    imagesUploaded: number;
    imagesSkipped: number;
  };
}

// ------------------------------------------------------------ protecciones

const DENIED_PASSWORDS = ["marykekas-prueba-local-1", "marykekas-gerente-local-1"];
const DENIED_FRAGMENTS = ["password", "contrasena", "contraseña", "123456", "qwerty", "abc123", "prueba-local"];

/** Motivo por el que la contraseña no sirve para producción, o null si sirve. Nunca la repite. */
export function passwordProblem(password: string, email: string): string | null {
  const pw = password ?? "";
  const lower = pw.toLowerCase();
  if (pw.length < 12) return "la contraseña debe tener al menos 12 caracteres";
  if (pw.length > 72) return "la contraseña no puede pasar de 72 caracteres";
  if (DENIED_PASSWORDS.includes(lower)) return "es una contraseña de prueba conocida";
  if (DENIED_FRAGMENTS.some((f) => lower.includes(f))) return "contiene una palabra o secuencia demasiado común";
  const local = (email ?? "").split("@")[0]?.toLowerCase() ?? "";
  if (local.length >= 4 && lower.includes(local)) return "no debe contener el correo";
  if (new Set(pw).size < 6) return "es demasiado repetitiva";
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter((r) => r.test(pw)).length;
  if (classes < 3 && pw.length < 16) return "mezcla mayúsculas, minúsculas, números o símbolos (o usa 16 caracteres o más)";
  return null;
}

const RESERVED_TLDS = ["test", "local", "localhost", "invalid", "example"];
const RESERVED_DOMAINS = ["example.com", "example.net", "example.org", STAFF_EMAIL_DOMAIN];

/** Motivo por el que el correo no sirve para la dueña real, o null si sirve. */
export function ownerEmailProblem(email: string): string | null {
  const e = (email ?? "").trim().toLowerCase();
  const m = /^[^\s@]+@((?:[a-z0-9-]+\.)+([a-z]{2,}))$/.exec(e);
  if (!m) return "el correo no es válido";
  const [, domain, tld] = m;
  if (RESERVED_TLDS.includes(tld)) return `el dominio .${tld} es de prueba o reservado`;
  if (RESERVED_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) return `el dominio ${domain} es reservado`;
  return null;
}

/**
 * Supabase local: sin más. En la nube: HTTPS y `--confirmo=<host>` con el host EXACTO de la URL,
 * para no sembrar por error el proyecto equivocado (por ejemplo, producción en vez de staging).
 */
export function assertProductionTarget(url: string, confirm: string | undefined): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL falta o no es una URL válida.");
  }
  if (LOCAL_HOSTS.has(parsed.hostname)) return;
  if (parsed.protocol !== "https:") throw new Error("Fuera de esta máquina la URL de Supabase debe ser https.");
  if (confirm !== parsed.hostname) {
    throw new Error(
      `Vas a escribir en el proyecto de Supabase "${parsed.hostname}". Si es correcto, vuelve a correr con --confirmo=${parsed.hostname}`,
    );
  }
}

function cleanName(value: string | undefined, what: string): string {
  const v = (value ?? "").trim();
  if (v.length < 1 || v.length > 120) throw new Error(`${what}: de 1 a 120 caracteres.`);
  return v;
}

function cleanTables(list: string[]): string[] {
  const out: string[] = [];
  for (const raw of list) {
    const name = raw.trim();
    if (name.length < 1 || name.length > 120) throw new Error("Nombre de mesa inválido (de 1 a 120 caracteres).");
    if (!out.includes(name)) out.push(name);
  }
  if (out.length > 200) throw new Error("Demasiadas mesas (máximo 200).");
  return out;
}

const splitTables = (s: string) => s.split(",").filter((x) => x.trim().length > 0);

/** Opciones de la línea de comandos. Lanza ante opciones desconocidas o combinaciones inválidas. */
export function parseProductionArgs(argv: string[]): ProductionOptions {
  const o: ProductionOptions = { catalog: "vacio", photos: false, dryRun: false, confirm: undefined, tables: undefined };
  for (const arg of argv) {
    if (arg === "--simular") o.dryRun = true;
    else if (arg === "--fotos") o.photos = true;
    else if (arg.startsWith("--catalogo=")) {
      const v = arg.slice("--catalogo=".length);
      if (v !== "vacio" && v !== "marykekas") throw new Error(`catálogo inválido: ${v} (vacio o marykekas)`);
      o.catalog = v;
    } else if (arg.startsWith("--confirmo=")) {
      o.confirm = arg.slice("--confirmo=".length).trim().toLowerCase() || undefined;
    } else if (arg.startsWith("--mesas=")) {
      const list = splitTables(arg.slice("--mesas=".length));
      if (list.length === 0) throw new Error("--mesas= necesita al menos un nombre");
      o.tables = cleanTables(list);
    } else throw new Error(`opción desconocida: ${arg}`);
  }
  if (o.photos && o.catalog !== "marykekas") throw new Error("--fotos solo sirve con --catalogo=marykekas");
  return o;
}

/** Datos del negocio y de la dueña, SOLO de variables SEED_PROD_* (nunca de los valores de prueba). */
export function readProductionInput(source: Record<string, string | undefined>): ProductionInput {
  const need = (name: string) => {
    const v = source[name];
    if (!v || !v.trim()) throw new Error(`Falta ${name} en el entorno.`);
    return v;
  };
  const orgName = cleanName(need("SEED_PROD_ORG_NAME"), "SEED_PROD_ORG_NAME");
  const ownerEmail = need("SEED_PROD_OWNER_EMAIL").trim().toLowerCase();
  const ownerPassword = need("SEED_PROD_OWNER_PASSWORD");
  const ownerName = cleanName(need("SEED_PROD_OWNER_NAME"), "SEED_PROD_OWNER_NAME");
  const branchName = cleanName(source.SEED_PROD_BRANCH_NAME ?? "Matriz", "SEED_PROD_BRANCH_NAME");
  const timezone = (source.SEED_PROD_TIMEZONE ?? "America/Cancun").trim();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw new Error(`SEED_PROD_TIMEZONE: zona horaria inválida (${timezone}).`);
  }
  const emailIssue = ownerEmailProblem(ownerEmail);
  if (emailIssue) throw new Error(`SEED_PROD_OWNER_EMAIL: ${emailIssue}.`);
  const pwIssue = passwordProblem(ownerPassword, ownerEmail);
  if (pwIssue) throw new Error(`SEED_PROD_OWNER_PASSWORD: ${pwIssue}.`);
  return {
    orgName,
    branchName,
    timezone,
    ownerEmail,
    ownerPassword,
    ownerName,
    tables: cleanTables(splitTables(source.SEED_PROD_TABLES ?? "")),
  };
}

export function loadProductionEnv(): ProductionEnv {
  const file = readDotEnvLocal();
  const get = (name: string) => {
    const v = process.env[name] ?? file[name];
    if (!v) throw new Error(`Falta ${name} (entorno o .env.local).`);
    return v;
  };
  return {
    url: get("NEXT_PUBLIC_SUPABASE_URL"),
    anonKey: get("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    serviceRoleKey: get("SUPABASE_SERVICE_ROLE_KEY"),
  };
}

// ------------------------------------------------------------------ seed

function must<T>(r: CatalogResult<T>, what: string): T {
  if (!r.ok) throw new Error(`${what}: ${r.error}`);
  return r.data;
}

const noSession = { auth: { persistSession: false, autoRefreshToken: false } } as const;

async function findUserId(admin: SupabaseClient, email: string): Promise<string | undefined> {
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`listar usuarios: ${error.message}`);
    const hit = data.users.find((u) => u.email?.toLowerCase() === email);
    if (hit) return hit.id;
    if (data.users.length < 200) return undefined;
  }
}

export async function seedProduction(opts: {
  env?: ProductionEnv;
  input: ProductionInput;
  options: ProductionOptions;
  fetchImage?: (url: string) => Promise<Buffer | null>;
  log?: (m: string) => void;
}): Promise<ProductionSummary> {
  const env = opts.env ?? loadProductionEnv();
  const options = opts.options;
  const log = opts.log ?? ((m: string) => console.log(m));
  assertProductionTarget(env.url, options.confirm);
  const target = new URL(env.url).hostname;

  // Se vuelven a validar aquí: el seed nunca corre con datos sin revisar, venga de donde venga.
  const input: ProductionInput = {
    ...opts.input,
    orgName: cleanName(opts.input.orgName, "nombre del negocio"),
    branchName: cleanName(opts.input.branchName, "nombre de la sucursal"),
    ownerName: cleanName(opts.input.ownerName, "nombre de la dueña"),
    ownerEmail: opts.input.ownerEmail.trim().toLowerCase(),
    tables: cleanTables(options.tables ?? opts.input.tables),
  };
  const emailIssue = ownerEmailProblem(input.ownerEmail);
  if (emailIssue) throw new Error(`correo de la dueña: ${emailIssue}.`);
  const pwIssue = passwordProblem(input.ownerPassword, input.ownerEmail);
  if (pwIssue) throw new Error(`contraseña de la dueña: ${pwIssue}.`);
  new Intl.DateTimeFormat("en-US", { timeZone: input.timezone });

  const summary: ProductionSummary = {
    dryRun: options.dryRun === true,
    target,
    orgId: "",
    ownerId: "",
    created: false,
    ownerCreated: false,
    timezone: input.timezone,
    timezoneChanged: false,
    taxes: 0,
    tablesCreated: 0,
    tablesTotal: input.tables.length,
    catalog: {
      mode: options.catalog,
      categoriesCreated: 0,
      productsCreated: 0,
      productsConfigured: 0,
      groupsCreated: 0,
      promotionsCreated: 0,
      imagesUploaded: 0,
      imagesSkipped: 0,
    },
  };
  if (options.dryRun) {
    log(
      [
        `Simulación (no se escribió nada) contra ${target}:`,
        `  negocio "${input.orgName}", sucursal "${input.branchName}" (${input.timezone}), dueña ${input.ownerEmail}`,
        `  mesas: ${input.tables.length ? input.tables.join(", ") : "ninguna"}`,
        `  catálogo: ${options.catalog === "marykekas" ? `Mary Kekas (${C.CATEGORIES.length} categorías, ${C.FOOD_PRODUCTS.length + C.DRINKS.length} productos, ${C.PROMOTIONS.length} promociones${options.photos ? ", con fotos" : ", sin fotos"})` : "vacío"}`,
        "  no se crean empleados, PIN, propinas, horarios, equipos ni ventas.",
      ].join("\n"),
    );
    return summary;
  }

  const admin: SupabaseClient = createClient(env.url, env.serviceRoleKey, noSession);

  // 1. Cuenta de la dueña: si existe no se toca (su contraseña no se cambia).
  let ownerId = await findUserId(admin, input.ownerEmail);
  if (!ownerId) {
    const c = await admin.auth.admin.createUser({ email: input.ownerEmail, password: input.ownerPassword, email_confirm: true });
    if (c.error || !c.data.user) throw new Error(`crear la cuenta de la dueña: ${c.error?.message ?? "sin usuario"}`);
    ownerId = c.data.user.id;
    summary.ownerCreated = true;
  }
  summary.ownerId = ownerId;

  // 2. Negocio: el de ese nombre donde ella es dueña; si falta, `register_org` con su sesión.
  const owner = createClient(env.url, env.anonKey, noSession);
  const signed = await owner.auth.signInWithPassword({ email: input.ownerEmail, password: input.ownerPassword });
  if (signed.error) {
    throw new Error("No se pudo iniciar sesión como la dueña: ¿la cuenta ya existía con otra contraseña?");
  }
  const found = await admin.from("orgs").select("id").eq("name", input.orgName);
  if (found.error) throw new Error(`buscar negocio: ${found.error.message}`);
  const ids = (found.data ?? []).map((o: { id: string }) => o.id);
  let orgId: string | undefined;
  if (ids.length > 0) {
    const mem = await admin
      .from("memberships")
      .select("org_id")
      .eq("user_id", ownerId)
      .eq("role", "owner")
      .eq("active", true)
      .in("org_id", ids);
    if (mem.error) throw new Error(`buscar membresía: ${mem.error.message}`);
    orgId = (mem.data ?? [])[0]?.org_id as string | undefined;
  }
  if (!orgId) {
    const r = await owner.rpc("register_org", {
      p_org_name: input.orgName,
      p_branch_name: input.branchName,
      p_display_name: input.ownerName,
    });
    if (r.error || typeof r.data !== "string") throw new Error(`register_org: ${r.error?.message ?? "sin id"}`);
    orgId = r.data;
    summary.created = true;
  }
  const org: string = orgId;
  summary.orgId = org;
  const ctx: CatalogCtx = { db: admin, orgId: org };

  // 3. Sucursal y zona horaria (la app no la edita; aquí se fija).
  const branch = must(await listBranches(ctx), "sucursales").find((b) => b.name === input.branchName);
  if (!branch) throw new Error(`el negocio existe pero no tiene la sucursal "${input.branchName}"`);
  const tz = await admin.from("branches").select("timezone").eq("org_id", org).eq("id", branch.id).single();
  if (tz.error || !tz.data) throw new Error("leer la zona horaria de la sucursal");
  if (tz.data.timezone !== input.timezone) {
    const up = await admin.from("branches").update({ timezone: input.timezone }).eq("org_id", org).eq("id", branch.id);
    if (up.error) throw new Error(`fijar la zona horaria: ${up.error.message}`);
    summary.timezoneChanged = true;
  }

  // 4. Impuestos por omisión (los siembra la base al crear el negocio).
  const taxes = must(await listTaxes(ctx), "impuestos");
  const iva = taxes.find((t) => t.rate_bps === 1600 && t.kind === "rate");
  if (!iva) throw new Error("el negocio no tiene IVA 16 %");
  summary.taxes = taxes.length;

  // 5. Mesas: por nombre; las que ya existen no se tocan.
  const tablesNow = must(await listTables(ctx, branch.id), "mesas");
  for (const name of input.tables) {
    if (tablesNow.some((t) => t.name === name)) continue;
    must(await createTable(ctx, branch.id, { name }), `mesa ${name}`);
    summary.tablesCreated++;
  }

  // 6. Catálogo opcional: SOLO crea lo que falta. Un producto ya existente se configura (grupos,
  //    precios, activo) únicamente si aún no tiene ningún precio por sección (corrida anterior a
  //    medias); si la dueña ya lo editó, no se toca.
  if (options.catalog === "marykekas") await seedCatalog(admin, ctx, iva.id, options.photos, opts.fetchImage ?? defaultFetchImage, log, summary);

  return summary;
}

async function seedCatalog(
  admin: SupabaseClient,
  ctx: CatalogCtx,
  taxId: string,
  photos: boolean,
  fetchImage: (url: string) => Promise<Buffer | null>,
  log: (m: string) => void,
  summary: ProductionSummary,
): Promise<void> {
  const s = summary.catalog;
  async function attachImage(kind: "product" | "category", id: string, label: string, url: string): Promise<void> {
    if (!photos) return;
    try {
      const file = await fetchImage(url);
      if (!file) throw new Error("descarga fallida");
      const { webp } = await processImage(file, "image/jpeg");
      const p = `${ctx.orgId}/${randomUUID()}.webp`;
      const up = await admin.storage.from("catalog").upload(p, webp, { contentType: "image/webp" });
      if (up.error) throw new Error("subida fallida");
      const set = await (kind === "product" ? setProductImagePath : setCategoryImagePath)(ctx, id, p);
      if (!set.ok) {
        await admin.storage.from("catalog").remove([p]);
        throw new Error("no se pudo guardar la ruta");
      }
      s.imagesUploaded++;
    } catch (e) {
      s.imagesSkipped++;
      log(`aviso: sin foto para ${label} (${e instanceof Error ? e.message : "error"})`);
    }
  }

  // Categorías.
  const catByName = new Map(must(await listCategories(ctx), "categorías").map((c) => [c.name, c]));
  for (const c of C.CATEGORIES) {
    if (catByName.has(c.name)) continue;
    const row = must(await createCategory(ctx, { name: c.name }), `categoría ${c.name}`);
    catByName.set(c.name, row);
    s.categoriesCreated++;
    await attachImage("category", row.id, `categoría ${c.name}`, c.imageUrl);
  }

  // Grupos, secciones y opciones (se crean las que falten).
  const groupsNow = must(await listGroups(ctx), "grupos");
  const groupIds: Record<keyof typeof C.GROUPS, string> = { guisado: "", guisadoExtra: "", complementos: "" };
  const sectionIds: Record<"guisado" | "guisadoExtra", Record<string, string>> = { guisado: {}, guisadoExtra: {} };
  for (const key of Object.keys(C.GROUPS) as (keyof typeof C.GROUPS)[]) {
    const def = C.GROUPS[key];
    let g = groupsNow.find((x) => x.name === def.name);
    if (!g) {
      const made = must(await createGroup(ctx, { name: def.name, minSelect: def.minSelect, maxSelect: def.maxSelect }), `grupo ${def.name}`);
      g = { ...made, sections: [], modifiers: [] };
      s.groupsCreated++;
    }
    groupIds[key] = g.id;
    if (key === "complementos") {
      for (const name of C.COMPLEMENTOS) {
        if (g.modifiers.some((m) => m.name === name)) continue;
        must(await createModifier(ctx, { groupId: g.id, name, priceCents: C.COMPLEMENTO_PRICE_CENTS }), `opción ${name}`);
      }
      continue;
    }
    for (const sec of C.SECTIONS) {
      let section = g.sections.find((x) => x.name === sec);
      if (!section) section = must(await createSection(ctx, { groupId: g.id, name: sec }), `sección ${sec}`);
      sectionIds[key][sec] = section.id;
      for (const name of C.GUISADOS[sec]) {
        if (g.modifiers.some((m) => m.name === name && m.section_id === section.id)) continue;
        must(await createModifier(ctx, { groupId: g.id, sectionId: section.id, name, priceCents: 0 }), `opción ${name}`);
      }
    }
  }

  // Productos.
  const prodByName = new Map(must(await listProducts(ctx), "productos").map((p) => [p.name, p]));
  for (const p of C.FOOD_PRODUCTS) {
    let row = prodByName.get(p.name);
    if (!row) {
      row = must(
        await createProduct(ctx, { categoryId: catByName.get(p.category)!.id, taxId, name: p.name, basePriceCents: 0 }),
        `producto ${p.name}`,
      );
      prodByName.set(p.name, row);
      s.productsCreated++;
      await attachImage("product", row.id, `producto ${p.name}`, p.imageUrl);
    }
    const detail = must(await getProduct(ctx, row.id), `leer ${p.name}`);
    if (detail.section_prices.length > 0) continue; // ya configurado (o editado): no se toca
    must(await setProductGroups(ctx, row.id, [groupIds.guisado, groupIds.guisadoExtra, groupIds.complementos]), `grupos de ${p.name}`);
    const fam = C.FAMILY_PRICES[p.family];
    const prices = (["guisado", "guisadoExtra"] as const).flatMap((key) =>
      C.SECTIONS.map((sec, i) => ({ groupId: groupIds[key], sectionId: sectionIds[key][sec], priceCents: fam[key][i] })),
    );
    must(await setSectionPrices(ctx, row.id, prices), `precios de ${p.name}`);
    must(await setProductActive(ctx, row.id, true), `activar ${p.name}`);
    s.productsConfigured++;
  }
  for (const name of C.DRINKS) {
    if (prodByName.has(name)) continue;
    const row = must(
      await createProduct(ctx, { categoryId: catByName.get("Bebidas")!.id, taxId, name, basePriceCents: C.DRINK_PRICE_CENTS }),
      `producto ${name}`,
    );
    prodByName.set(name, row);
    s.productsCreated++;
  }

  // Promociones: solo las que faltan (las existentes, con sus días y objetivos, no se tocan).
  const promos = must(await listPromotions(ctx), "promociones");
  for (const p of C.PROMOTIONS) {
    if (promos.some((x) => x.name === p.name)) continue;
    const targets = p.targets.map((t) => ({
      productId: prodByName.get(t.product)!.id,
      sectionId: t.section ? sectionIds.guisado[t.section] : null,
    }));
    must(await createPromotion(ctx, { name: p.name, ...p.input, daysOfWeek: [...p.input.daysOfWeek] }, targets), `promoción ${p.name}`);
    s.promotionsCreated++;
  }
}

// ------------------------------------------------------------ ejecución directa

export function describeSummary(r: ProductionSummary, input: ProductionInput): string {
  if (r.dryRun) return "Simulación terminada: no se escribió nada.";
  const c = r.catalog;
  return [
    `Seed de producción en ${r.target}`,
    `  negocio "${input.orgName}": ${r.orgId} (${r.created ? "creado" : "ya existía"})`,
    `  dueña ${input.ownerEmail}: ${r.ownerCreated ? "cuenta creada (confirmada)" : "la cuenta ya existía; su contraseña no se cambió"}`,
    `  sucursal "${input.branchName}", zona ${r.timezone}${r.timezoneChanged ? " (ajustada)" : ""}`,
    `  impuestos: ${r.taxes}; mesas creadas: ${r.tablesCreated} de ${r.tablesTotal}`,
    c.mode === "marykekas"
      ? `  catálogo Mary Kekas (datos al ${C.DATA_DATE}): ${c.categoriesCreated} categorías, ${c.groupsCreated} grupos, ${c.productsCreated} productos y ${c.promotionsCreated} promociones nuevas; ${c.productsConfigured} productos configurados; fotos subidas ${c.imagesUploaded}, omitidas ${c.imagesSkipped}`
      : "  catálogo: vacío (se captura en Catálogo)",
    "  no se crearon empleados, PIN, propinas, horarios, equipos ni ventas.",
  ].join("\n");
}

if (/produccion\.ts$/.test(process.argv[1] ?? "")) {
  (async () => {
    const options = parseProductionArgs(process.argv.slice(2));
    const input = readProductionInput(process.env);
    const r = await seedProduction({ input, options });
    console.log(describeSummary(r, input));
  })().catch((e) => {
    console.error(e instanceof Error ? e.message : "el seed de producción falló");
    process.exit(1);
  });
}
