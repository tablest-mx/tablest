import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  assertProductionTarget,
  ownerEmailProblem,
  parseProductionArgs,
  passwordProblem,
  readProductionInput,
} from "../../scripts/seed/produccion";

/** Seed de producción: protecciones puras (sin base de datos). */

const STRONG = "Tacos-de-Canasta-2026";

describe("passwordProblem", () => {
  it("acepta una contraseña larga y variada", () => {
    expect(passwordProblem(STRONG, "mary@negocio.mx")).toBeNull();
    expect(passwordProblem("una frase larga sin numeros ni mayus", "mary@negocio.mx")).toBeNull(); // >= 16
  });

  it("rechaza las contraseñas por omisión del seed de prueba", () => {
    expect(passwordProblem("marykekas-prueba-local-1", "mary@negocio.mx")).not.toBeNull();
    expect(passwordProblem("marykekas-gerente-local-1", "mary@negocio.mx")).not.toBeNull();
  });

  it("rechaza cortas, repetitivas, poco variadas o que contienen el correo", () => {
    expect(passwordProblem("Corta-1", "mary@negocio.mx")).toMatch(/12/);
    expect(passwordProblem("aaaaaaaaaaaaaaaa", "mary@negocio.mx")).not.toBeNull();
    expect(passwordProblem("abcdefghijkl", "mary@negocio.mx")).not.toBeNull(); // una sola clase y < 16
    expect(passwordProblem("Marisol-2026-x!", "marisol@negocio.mx")).not.toBeNull();
    expect(passwordProblem("Password123!", "mary@negocio.mx")).not.toBeNull();
    expect(passwordProblem("", "mary@negocio.mx")).not.toBeNull();
  });
});

describe("ownerEmailProblem", () => {
  it("acepta un correo real", () => {
    expect(ownerEmailProblem("mary@marykekas.com")).toBeNull();
  });

  it("rechaza correos de prueba, reservados, internos o mal formados", () => {
    for (const e of [
      "owner@marykekas.test",
      "manager@marykekas.test",
      "x@algo.local",
      "x@algo.invalid",
      "x@staff.invalid",
      "x@example.com",
      "x@sub.example.org",
      "x@algo.localhost",
      "x@algo.example",
      "sin-arroba",
      "a@b",
      "",
    ]) {
      expect(ownerEmailProblem(e), e).not.toBeNull();
    }
  });
});

describe("assertProductionTarget", () => {
  it("Supabase local: no pide confirmación", () => {
    expect(() => assertProductionTarget("http://127.0.0.1:54321", undefined)).not.toThrow();
  });

  it("en la nube exige --confirmo con el host exacto", () => {
    const url = "https://abcd1234.supabase.co";
    expect(() => assertProductionTarget(url, undefined)).toThrow(/--confirmo=abcd1234\.supabase\.co/);
    expect(() => assertProductionTarget(url, "otro.supabase.co")).toThrow();
    expect(() => assertProductionTarget(url, "abcd1234")).toThrow();
    expect(() => assertProductionTarget(url, "abcd1234.supabase.co")).not.toThrow();
  });

  it("rechaza URLs mal formadas o sin HTTPS fuera de local", () => {
    expect(() => assertProductionTarget("no es url", "x")).toThrow();
    expect(() => assertProductionTarget("http://abcd.supabase.co", "abcd.supabase.co")).toThrow(/https/);
  });
});

describe("parseProductionArgs", () => {
  it("valores por omisión: catálogo vacío, sin fotos, sin simular", () => {
    expect(parseProductionArgs([])).toEqual({ catalog: "vacio", photos: false, dryRun: false, confirm: undefined, tables: undefined });
  });

  it("lee las opciones conocidas", () => {
    expect(
      parseProductionArgs(["--catalogo=marykekas", "--fotos", "--simular", "--confirmo=abc.supabase.co", "--mesas=Mesa 1, Mesa 2 ,Barra"]),
    ).toEqual({ catalog: "marykekas", photos: true, dryRun: true, confirm: "abc.supabase.co", tables: ["Mesa 1", "Mesa 2", "Barra"] });
  });

  it("rechaza opciones desconocidas o valores inválidos", () => {
    expect(() => parseProductionArgs(["--borrar-todo"])).toThrow();
    expect(() => parseProductionArgs(["--catalogo=otro"])).toThrow();
    expect(() => parseProductionArgs(["--fotos"])).toThrow(/marykekas/); // fotos sin catálogo
    expect(() => parseProductionArgs(["--mesas="])).toThrow();
  });
});

describe("readProductionInput", () => {
  const base = {
    SEED_PROD_ORG_NAME: "Mary Kekas",
    SEED_PROD_OWNER_EMAIL: "mary@marykekas.com",
    SEED_PROD_OWNER_PASSWORD: STRONG,
    SEED_PROD_OWNER_NAME: "Mary",
  };

  it("toma nombre, sucursal (Matriz), zona (America/Cancun) y mesas del entorno", () => {
    expect(readProductionInput({ ...base, SEED_PROD_TABLES: "Mesa 1,Barra" })).toEqual({
      orgName: "Mary Kekas",
      branchName: "Matriz",
      timezone: "America/Cancun",
      ownerEmail: "mary@marykekas.com",
      ownerPassword: STRONG,
      ownerName: "Mary",
      tables: ["Mesa 1", "Barra"],
    });
  });

  it("no usa las variables ni los valores por omisión del seed de prueba", () => {
    expect(() =>
      readProductionInput({ SEED_OWNER_EMAIL: "owner@marykekas.test", SEED_OWNER_PASSWORD: "marykekas-prueba-local-1", SEED_PROD_ORG_NAME: "X" }),
    ).toThrow(/SEED_PROD_OWNER_EMAIL/);
  });

  it("se niega con credenciales débiles o de prueba, sin repetir la contraseña en el error", () => {
    let msg = "";
    try {
      readProductionInput({ ...base, SEED_PROD_OWNER_PASSWORD: "marykekas-prueba-local-1" });
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).not.toBe("");
    expect(msg).not.toContain("marykekas-prueba-local-1");
    expect(() => readProductionInput({ ...base, SEED_PROD_OWNER_EMAIL: "owner@marykekas.test" })).toThrow();
  });

  it("zona horaria y nombres inválidos", () => {
    expect(() => readProductionInput({ ...base, SEED_PROD_TIMEZONE: "Marte/Olympus" })).toThrow(/zona/i);
    expect(() => readProductionInput({ ...base, SEED_PROD_ORG_NAME: "  " })).toThrow();
    expect(() => readProductionInput({ ...base, SEED_PROD_ORG_NAME: "x".repeat(121) })).toThrow();
  });
});

describe("aislamiento de los datos de prueba", () => {
  it("el seed de producción no importa los datos de prueba ni el seed de desarrollo", () => {
    const src = readFileSync("scripts/seed/produccion.ts", "utf8");
    expect(src).not.toMatch(/from\s+["']\.\/marykekas(\.data)?["']/);
    expect(src).not.toMatch(/from\s+["']\.\/demo-sales["']/);
    expect(src).toMatch(/from\s+["']\.\/catalogo\.marykekas["']/);
  });

  it("el catálogo compartido no trae cuentas, PIN ni personas", () => {
    const src = readFileSync("scripts/seed/catalogo.marykekas.ts", "utf8");
    for (const word of ["STAFF", "PIN", "OWNER", "MANAGER", "TIP_", "CLOCK", "@marykekas.test", "password"]) {
      expect(src, word).not.toContain(word);
    }
  });
});
