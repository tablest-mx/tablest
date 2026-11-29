import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * El proxy (sesión y redirecciones) no corre en `/api/cron/`: Vercel Cron no tiene sesión y
 * sería redirigido a /login. Se prueba el patrón tal como Next lo aplica (ruta completa).
 */

const src = readFileSync("src/proxy.ts", "utf8");
const literal = /matcher:\s*\["(.+?)"\]/.exec(src)?.[1];
const pattern = literal ? new RegExp(`^${JSON.parse(`"${literal}"`)}$`) : null;
const runs = (path: string) => pattern!.test(path);

describe("matcher del proxy", () => {
  it("existe un único patrón", () => {
    expect(pattern).not.toBeNull();
  });

  it("excluye las tareas programadas", () => {
    expect(runs("/api/cron/clock-photos")).toBe(false);
  });

  it("sigue corriendo en las pantallas y en otras rutas de /api", () => {
    for (const p of ["/", "/login", "/caja", "/equipo", "/checador", "/api/otra", "/api/cronos", "/settings/negocio"]) {
      expect(runs(p), p).toBe(true);
    }
  });
});
