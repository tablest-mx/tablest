import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { STAFF_EMAIL_DOMAIN } from "@/config/app";
import { loadLocalEnv } from "../db/helpers/local-env";

/**
 * El dominio de las cuentas internas de empleado está escrito en `src/config/app.ts`
 * y, a mano, en las migraciones SQL (no pueden leer la configuración de la app). Si
 * se cambia en un lado y no en el otro, la base dejaría de reconocer a los empleados
 * (o de proteger sus cuentas) sin que nada truene. Esta prueba lo impide.
 */

const MIGRATIONS = path.resolve(__dirname, "../../supabase/migrations");
const SUFFIX = `@${STAFF_EMAIL_DOMAIN}`;

/** Sentencias SQL sin comentarios de línea. */
function sqlCode(file: string): string {
  return fs
    .readFileSync(path.join(MIGRATIONS, file), "utf8")
    .split(/\r?\n/)
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

describe("dominio de las cuentas internas: la app y la base usan el mismo", () => {
  const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql"));
  const code = files.map(sqlCode).join("\n");

  it("todo literal de dominio de correo en las migraciones es el de la configuración", () => {
    const literals = [...code.matchAll(/'(@[a-z0-9.-]+)'/gi)].map((m) => m[1]);
    // Tres en el disparador de auth.users y uno en is_staff_email.
    expect(literals.length).toBeGreaterThanOrEqual(4);
    expect([...new Set(literals)]).toEqual([SUFFIX]);
  });

  it("la longitud con la que el SQL recorta el correo es la del dominio", () => {
    const comparisons = [...code.matchAll(/right\(lower\([a-z_.]+\),\s*(\d+)\)\s*=\s*'(@[^']+)'/gi)];
    expect(comparisons.length).toBeGreaterThanOrEqual(4);
    for (const [, length, literal] of comparisons) {
      expect(literal).toBe(SUFFIX);
      expect(Number(length)).toBe(SUFFIX.length);
    }
  });

  describe("en la base ya migrada", () => {
    let db: Client;
    beforeAll(async () => {
      db = new Client({ connectionString: loadLocalEnv().dbUrl });
      await db.connect();
    });
    afterAll(async () => {
      await db?.end();
    });

    it("is_staff_email reconoce exactamente el dominio de la configuración", async () => {
      const { rows } = await db.query<{ own: boolean; upper: boolean; other: boolean; sub: boolean }>(
        `select public.is_staff_email($1) as own,
                public.is_staff_email(upper($1)) as upper,
                public.is_staff_email('ana@ejemplo.mx') as other,
                public.is_staff_email($1 || '.mx') as sub`,
        [`x${SUFFIX}`],
      );
      expect(rows[0]).toEqual({ own: true, upper: true, other: false, sub: false });
    });
  });
});
