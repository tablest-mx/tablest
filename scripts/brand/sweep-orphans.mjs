// Barrido de logos huérfanos del bucket privado `business-logos` (Personalización).
//
//   node scripts/brand/sweep-orphans.mjs                    # solo LISTA (no borra nada)
//   node scripts/brand/sweep-orphans.mjs --delete           # borra los huérfanos listados
//   node scripts/brand/sweep-orphans.mjs --org=<uuid>       # solo la carpeta de ese negocio
//   node scripts/brand/sweep-orphans.mjs --min-age-minutes=N  # antigüedad mínima (60 por defecto)
//
// Huérfano = archivo del bucket al que no apunta `business_profile.logo_path` ni
// `business_profile.logo_mono_path` (motivo `unreferenced`), o que está en la carpeta de un negocio
// que ya no existe (`org_missing`), o fuera de cualquier carpeta de negocio (`unreferenced`).
// Aparecen si falla un borrado en Storage después de reemplazar o quitar el logo, o si falla la
// compensación de una subida. Los archivos más nuevos que la antigüedad mínima NUNCA se borran:
// una subida en curso sube los archivos ANTES de escribir la fila y se vería huérfana.
//
// Credenciales: NEXT_PUBLIC_SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY del entorno o de .env.local
// (clave de servicio: solo para quien opera el servidor). Sale con código 1 si algo falla.
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";

export const BUCKET = "business-logos";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PAGE = 1000;

/** Opciones de la línea de comandos. Lanza ante opciones desconocidas o valores inválidos. */
export function parseArgs(argv) {
  const opts = { delete: false, minAgeMinutes: 60, org: null };
  for (const arg of argv) {
    if (arg === "--delete") opts.delete = true;
    else if (arg.startsWith("--min-age-minutes=")) {
      const n = Number(arg.slice("--min-age-minutes=".length));
      if (!Number.isInteger(n) || n < 0) throw new Error(`antigüedad inválida: ${arg}`);
      opts.minAgeMinutes = n;
    } else if (arg.startsWith("--org=")) {
      const org = arg.slice("--org=".length).toLowerCase();
      if (!UUID_RE.test(org)) throw new Error(`negocio inválido: ${arg}`);
      opts.org = org;
    } else throw new Error(`opción desconocida: ${arg}`);
  }
  return opts;
}

/**
 * Lógica pura: qué archivos son huérfanos. `files`: [{ path, createdAt }]; `profiles`: filas de
 * `business_profile`; `orgIds`: negocios que existen. Devuelve { orphans: [{ path, reason }],
 * skippedRecent: [path] }.
 */
export function findOrphans({ files, profiles, orgIds, now, minAgeMs }) {
  const used = new Set();
  for (const p of profiles) {
    if (p.logo_path) used.add(p.logo_path);
    if (p.logo_mono_path) used.add(p.logo_mono_path);
  }
  const orgs = new Set(orgIds.map((o) => o.toLowerCase()));
  const orphans = [];
  const skippedRecent = [];
  for (const f of files) {
    if (used.has(f.path)) continue;
    const created = Date.parse(f.createdAt ?? "");
    if (minAgeMs > 0 && (!Number.isFinite(created) || now - created < minAgeMs)) {
      skippedRecent.push(f.path);
      continue;
    }
    const folder = f.path.includes("/") ? f.path.split("/")[0].toLowerCase() : null;
    orphans.push({ path: f.path, reason: folder && UUID_RE.test(folder) && !orgs.has(folder) ? "org_missing" : "unreferenced" });
  }
  return { orphans, skippedRecent };
}

async function listAll(bucket, prefix) {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await bucket.list(prefix, { limit: PAGE, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw new Error(`no se pudo listar ${prefix || "/"}: ${error.message}`);
    out.push(...data);
    if (data.length < PAGE) return out;
  }
}

/** Archivos del bucket ({ path, createdAt }), de un negocio o de todos (un nivel de carpetas). */
export async function listBucket(admin, org = null) {
  const bucket = admin.storage.from(BUCKET);
  const files = [];
  const folders = [];
  if (org) folders.push(org);
  else {
    for (const item of await listAll(bucket, "")) {
      if (item.id === null) folders.push(item.name); // carpeta
      else files.push({ path: item.name, createdAt: item.created_at });
    }
  }
  for (const folder of folders) {
    for (const item of await listAll(bucket, folder)) {
      if (item.id !== null) files.push({ path: `${folder}/${item.name}`, createdAt: item.created_at });
    }
  }
  return files;
}

async function selectAll(admin, table, columns, org) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    let q = admin.from(table).select(columns).range(from, from + PAGE - 1);
    if (org) q = q.eq(table === "orgs" ? "id" : "org_id", org);
    const { data, error } = await q;
    if (error) throw new Error(`no se pudo leer ${table}: ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}

/** Barrido completo. Con `opts.delete`, borra los huérfanos y devuelve lo borrado en `deleted`. */
export async function sweep(admin, opts) {
  const files = await listBucket(admin, opts.org);
  const profiles = await selectAll(admin, "business_profile", "org_id, logo_path, logo_mono_path", opts.org);
  const orgIds = (await selectAll(admin, "orgs", "id", opts.org)).map((o) => o.id);
  const result = findOrphans({ files, profiles, orgIds, now: Date.now(), minAgeMs: opts.minAgeMinutes * 60_000 });
  const deleted = [];
  if (opts.delete) {
    const paths = result.orphans.map((o) => o.path);
    for (let i = 0; i < paths.length; i += 100) {
      const chunk = paths.slice(i, i + 100);
      const { error } = await admin.storage.from(BUCKET).remove(chunk);
      if (error) throw new Error(`no se pudo borrar: ${error.message}`);
      deleted.push(...chunk);
    }
  }
  return { ...result, deleted };
}

function loadEnv() {
  let file = {};
  try {
    const text = readFileSync(path.resolve(process.cwd(), ".env.local"), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) file[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {
    file = {};
  }
  const get = (name) => {
    const v = process.env[name] ?? file[name];
    if (!v) throw new Error(`Falta ${name} (entorno o .env.local).`);
    return v;
  };
  return { url: get("NEXT_PUBLIC_SUPABASE_URL"), key: get("SUPABASE_SERVICE_ROLE_KEY") };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const env = loadEnv();
  const admin = createClient(env.url, env.key, { auth: { persistSession: false, autoRefreshToken: false } });
  const r = await sweep(admin, opts);
  for (const o of r.orphans) console.log(`${opts.delete ? "borrado" : "huérfano"}\t${o.reason}\t${o.path}`);
  console.log(
    `${r.orphans.length} huérfano(s); ${r.skippedRecent.length} reciente(s) sin tocar (< ${opts.minAgeMinutes} min)` +
      (opts.delete ? `; ${r.deleted.length} borrado(s).` : ". Nada se borró (usa --delete)."),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
