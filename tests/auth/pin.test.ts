import { afterEach, describe, expect, it } from "vitest";
import { hashClockPin, hashPin, isValidNewPin, isValidPin, verifyPin } from "@/lib/auth/pin";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const PEPPER = process.env.PIN_PEPPER!;

afterEach(() => {
  process.env.PIN_PEPPER = PEPPER;
});

describe("isValidPin", () => {
  it("acepta solo de 4 a 6 dígitos", () => {
    expect(isValidPin("123")).toBe(false);
    expect(isValidPin("1234")).toBe(true);
    expect(isValidPin("12345")).toBe(true);
    expect(isValidPin("123456")).toBe(true);
    expect(isValidPin("1234567")).toBe(false);
    expect(isValidPin("12a4")).toBe(false);
    expect(isValidPin("")).toBe(false);
    expect(isValidPin(" 1234")).toBe(false);
    expect(isValidPin("1234\n")).toBe(false);
    expect(isValidPin("١٢٣٤")).toBe(false); // dígitos no ASCII
    expect(isValidPin(1234 as unknown as string)).toBe(false);
  });
});

describe("isValidNewPin (0056)", () => {
  it("un PIN de entrada NUEVO es de 5 o 6 dígitos ASCII; los de 4 ya no se dan de alta", () => {
    expect(isValidNewPin("1234")).toBe(false);
    expect(isValidNewPin("12345")).toBe(true);
    expect(isValidNewPin("123456")).toBe(true);
    expect(isValidNewPin("1234567")).toBe(false);
    expect(isValidNewPin("12a45")).toBe(false);
    expect(isValidNewPin(" 12345")).toBe(false);
    expect(isValidNewPin("12345\n")).toBe(false);
    expect(isValidNewPin("١٢٣٤٥")).toBe(false);
    expect(isValidNewPin(12345 as unknown as string)).toBe(false);
  });
});

describe("hashPin / verifyPin", () => {
  it("verifyPin acepta el PIN correcto y rechaza el incorrecto", async () => {
    const hash = await hashPin(ORG_A, "4821");
    expect(await verifyPin(ORG_A, "4821", hash)).toBe(true);
    expect(await verifyPin(ORG_A, "4822", hash)).toBe(false);
    expect(await verifyPin(ORG_A, "48210", hash)).toBe(false);
    expect(await verifyPin(ORG_A, "no-es-pin", hash)).toBe(false);
    expect(await verifyPin(ORG_B, "4821", hash)).toBe(false);
  });

  it("es determinista dentro de un negocio (lo exige la unicidad por negocio)", async () => {
    expect(await hashPin(ORG_A, "4821")).toBe(await hashPin(ORG_A, "4821"));
    expect(await hashPin(ORG_A.toUpperCase(), "4821")).toBe(await hashPin(ORG_A, "4821"));
  });

  it("el mismo PIN en dos negocios produce hashes distintos", async () => {
    expect(await hashPin(ORG_A, "4821")).not.toBe(await hashPin(ORG_B, "4821"));
  });

  it("el hash es bcrypt y no contiene el PIN", async () => {
    const hash = await hashPin(ORG_A, "482193");
    expect(hash).toMatch(/^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/);
    expect(hash).not.toContain("482193");
  });

  it("depende del secreto del servidor: con otro secreto el hash cambia", async () => {
    const one = await hashPin(ORG_A, "4821");
    process.env.PIN_PEPPER = "otro-secreto-de-prueba-con-mas-de-32-caracteres";
    expect(await hashPin(ORG_A, "4821")).not.toBe(one);
  });

  it("falla cerrado si falta el secreto o es corto", async () => {
    delete process.env.PIN_PEPPER;
    await expect(hashPin(ORG_A, "4821")).rejects.toThrow(/PIN_PEPPER/);
    await expect(verifyPin(ORG_A, "4821", "x")).rejects.toThrow(/PIN_PEPPER/);
    process.env.PIN_PEPPER = "corto";
    await expect(hashPin(ORG_A, "4821")).rejects.toThrow(/PIN_PEPPER/);
  });

  it("rechaza PIN o negocio con formato inválido en lugar de hashearlos", async () => {
    await expect(hashPin(ORG_A, "12")).rejects.toThrow();
    await expect(hashPin("no-es-uuid", "1234")).rejects.toThrow();
  });
});

describe("hashClockPin (PIN de checada, Bloque 4)", () => {
  it("hashClockPin es determinista por negocio y distinto de hashPin con el mismo PIN", async () => {
    const clock = await hashClockPin(ORG_A, "4821");
    expect(await hashClockPin(ORG_A, "4821")).toBe(clock);
    expect(await hashClockPin(ORG_A.toUpperCase(), "4821")).toBe(clock);
    // Separación de dominio: no sirve como PIN de caja ni de autorización.
    expect(clock).not.toBe(await hashPin(ORG_A, "4821"));
    expect(await verifyPin(ORG_A, "4821", clock)).toBe(false);
    // Por negocio: el mismo PIN en otro negocio da otro hash.
    expect(await hashClockPin(ORG_B, "4821")).not.toBe(clock);
    expect(await hashClockPin(ORG_A, "4822")).not.toBe(clock);
    expect(clock).toMatch(/^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/);
    expect(clock).not.toContain("4821");
  });

  it("PIN de 3 o 7 dígitos lanza", async () => {
    await expect(hashClockPin(ORG_A, "123")).rejects.toThrow();
    await expect(hashClockPin(ORG_A, "1234567")).rejects.toThrow();
    await expect(hashClockPin(ORG_A, "12a4")).rejects.toThrow();
    await expect(hashClockPin("no-es-uuid", "1234")).rejects.toThrow();
  });

  it("falla cerrado sin PIN_PEPPER", async () => {
    delete process.env.PIN_PEPPER;
    await expect(hashClockPin(ORG_A, "4821")).rejects.toThrow(/PIN_PEPPER/);
  });
});
