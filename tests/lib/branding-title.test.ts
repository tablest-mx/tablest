import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { BRAND_PATH_HEADER, resolveTitle, titleUsesBusinessName } from "@/lib/branding/title";

/**
 * Personalización (revisión, G3): el título de la pestaña no consulta la base en rutas públicas
 * ni en los tickets, y en las demás lee solo el nombre (sin firmar logos).
 */

describe("titleUsesBusinessName", () => {
  it("rutas públicas, PIN y tickets: título fijo (sin consultar)", () => {
    for (const p of [
      "/",
      "/login",
      "/login/",
      "/register",
      "/caja/unlock",
      "/imprimir/cuenta",
      "/imprimir/recibo/abc",
      "/imprimir",
      "/dev/ui",
    ]) {
      expect(titleUsesBusinessName(p), p).toBe(false);
    }
  });

  it("pantallas del negocio: sí (y una ruta desconocida o sin dato, también: el comportamiento de antes)", () => {
    for (const p of ["/dashboard", "/caja", "/caja/link", "/settings/negocio", "/catalog", "/loginx", "/imprimirx", null, ""]) {
      expect(titleUsesBusinessName(p), String(p)).toBe(true);
    }
  });
});

describe("resolveTitle", () => {
  it("en una ruta pública no llama al cargador y devuelve Table St.", async () => {
    const load = vi.fn(async () => "Mary Kekas");
    expect(await resolveTitle("/login", load)).toBe("Table St.");
    expect(await resolveTitle("/imprimir/cuenta", load)).toBe("Table St.");
    expect(await resolveTitle("/caja/unlock", load)).toBe("Table St.");
    expect(load).not.toHaveBeenCalled();
  });

  it("en una pantalla del negocio usa el nombre; sin nombre o si falla, Table St.", async () => {
    expect(await resolveTitle("/dashboard", async () => "Mary Kekas")).toBe("Mary Kekas");
    expect(await resolveTitle("/caja", async () => null)).toBe("Table St.");
    expect(await resolveTitle("/caja", async () => Promise.reject(new Error("x")))).toBe("Table St.");
  });
});

describe("cableado", () => {
  it("el layout usa resolveTitle con la ruta del proxy y la lectura solo de nombre", () => {
    const src = readFileSync("src/app/layout.tsx", "utf8");
    expect(src).toContain("resolveTitle(");
    expect(src).toContain("BRAND_PATH_HEADER");
    expect(src).toContain("getCurrentBusinessName");
    expect(src).not.toContain("getCurrentBranding");
  });
  it("el proxy siempre fija la cabecera con la ruta (pisa la que mande el cliente)", () => {
    const src = readFileSync("src/proxy.ts", "utf8");
    expect(BRAND_PATH_HEADER).toMatch(/^x-/);
    expect(src).toMatch(/request\.headers\.set\(BRAND_PATH_HEADER, request\.nextUrl\.pathname\)/);
  });
});
