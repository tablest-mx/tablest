import { afterEach, describe, expect, it } from "vitest";
import { signDevice, verifyDevice } from "@/lib/auth/device";

const LINK = {
  orgId: "11111111-1111-4111-8111-111111111111",
  branchId: "33333333-3333-4333-8333-333333333333",
};
const SECRET = process.env.DEVICE_COOKIE_SECRET!;

afterEach(() => {
  process.env.DEVICE_COOKIE_SECRET = SECRET;
});

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

describe("cookie de vinculación de la computadora de caja", () => {
  it("lo firmado se verifica y devuelve negocio y sucursal", () => {
    expect(verifyDevice(signDevice(LINK))).toEqual(LINK);
  });

  it("rechaza valores ausentes o mal formados", () => {
    for (const v of [undefined, "", "abc", "a.b", "a.b.c", ".", `${b64(LINK)}.`]) {
      expect(verifyDevice(v), String(v)).toBeNull();
    }
  });

  it("rechaza un contenido alterado aunque conserve la firma", () => {
    const [, sig] = signDevice(LINK).split(".");
    const forged = b64({ v: 1, o: "22222222-2222-4222-8222-222222222222", b: LINK.branchId });
    expect(verifyDevice(`${forged}.${sig}`)).toBeNull();
  });

  it("rechaza una firma alterada o hecha con otro secreto", () => {
    const value = signDevice(LINK);
    const [payload, sig] = value.split(".");
    const flipped = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    expect(verifyDevice(`${payload}.${flipped}`)).toBeNull();
    process.env.DEVICE_COOKIE_SECRET = "otro-secreto-de-prueba-con-mas-de-32-caracteres";
    expect(verifyDevice(value)).toBeNull();
  });

  it("vence al año, según la fecha firmada, y no acepta fechas futuras", () => {
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    expect(verifyDevice(signDevice(LINK, now - 364 * day), now)).toEqual(LINK);
    expect(verifyDevice(signDevice(LINK, now - 366 * day), now)).toBeNull();
    expect(verifyDevice(signDevice(LINK, now + day), now)).toBeNull();
  });

  it("rechaza un contenido firmado que no trae identificadores válidos", () => {
    expect(() => signDevice({ orgId: "x", branchId: LINK.branchId })).toThrow();
  });

  it("falla cerrado si falta el secreto o es corto", () => {
    const value = signDevice(LINK);
    delete process.env.DEVICE_COOKIE_SECRET;
    expect(() => signDevice(LINK)).toThrow(/DEVICE_COOKIE_SECRET/);
    expect(verifyDevice(value)).toBeNull();
    process.env.DEVICE_COOKIE_SECRET = "corto";
    expect(() => signDevice(LINK)).toThrow(/DEVICE_COOKIE_SECRET/);
    expect(verifyDevice(value)).toBeNull();
  });
});
