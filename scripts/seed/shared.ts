/**
 * Utilidades comunes de los seeds (`marykekas.ts`, `produccion.ts`). Sin datos de prueba.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { MAX_IMAGE_BYTES } from "../../src/lib/catalog/images";

/** Hosts de esta máquina (hostname exacto, no prefijos). */
export const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** `.env.local` del directorio actual como mapa (vacío si no existe). */
export function readDotEnvLocal(): Record<string, string> {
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
