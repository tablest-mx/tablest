import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Variables de conexión a Supabase LOCAL para las pruebas de base de datos.
 * Se leen de process.env y, si faltan, de `.env.local` (ver `.env.local.example`).
 * Las pruebas se niegan a correr contra algo que no sea la máquina local.
 */
export interface LocalEnv {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
  dbUrl: string;
}

const NAMES = {
  url: "NEXT_PUBLIC_SUPABASE_URL",
  anonKey: "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  serviceRoleKey: "SUPABASE_SERVICE_ROLE_KEY",
  dbUrl: "SUPABASE_DB_URL",
} as const;

function readDotEnvLocal(): Record<string, string> {
  const file = path.resolve(__dirname, "../../../.env.local");
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const value = line.slice(eq + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
    out[line.slice(0, eq).trim()] = value;
  }
  return out;
}

function assertLocal(name: string, value: string): void {
  const host = new URL(value).hostname;
  if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(host)) {
    throw new Error(
      `${name} apunta a "${host}". Las pruebas de base de datos solo corren contra Supabase local.`,
    );
  }
}

export function loadLocalEnv(): LocalEnv {
  const file = readDotEnvLocal();
  const env = {} as LocalEnv;
  for (const [key, name] of Object.entries(NAMES) as [keyof LocalEnv, string][]) {
    const value = process.env[name] ?? file[name];
    if (!value) {
      throw new Error(
        `Falta ${name}. Copia .env.local.example a .env.local y llena los valores de \`npx supabase status\`.`,
      );
    }
    env[key] = value;
  }
  assertLocal(NAMES.url, env.url);
  assertLocal(NAMES.dbUrl, env.dbUrl);
  return env;
}
