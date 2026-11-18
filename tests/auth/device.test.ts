import { afterEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { signDevice, verifyDevice } from "@/lib/auth/device";

const LINK = {
  orgId: "11111111-1111-4111-8111-111111111111",
  branchId: "33333333-3333-4333-8333-333333333333",
  deviceId: "55555555-5555-4555-8555-555555555555",
};
const SECRET = process.env.DEVICE_COOKIE_SECRET!;

afterEach(() => {
  process.env.DEVICE_COOKIE_SECRET = SECRET;
});

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

/** Firma un contenido arbitrario con el secreto y el prefijo de la versión indicada. */
function forge(payload: unknown, version: number): string {
  const p = b64(payload);
  const sig = createHmac("sha256", SECRET).update(`caja-device.v${version}.${p}`, "utf8").digest("base64url");
  return `${p}.${sig}`;
}

describe("cookie de vinculación de la computadora de caja", () => {
  it("lo firmado se verifica y devuelve negocio, sucursal y equipo", () => {
    expect(verifyDevice(signDevice(LINK))).toEqual(LINK);
  });

  it("normaliza a minúsculas los identificadores", () => {
    const upper = {
      orgId: LINK.orgId.toUpperCase(),
      branchId: LINK.branchId.toUpperCase(),
      deviceId: LINK.deviceId.toUpperCase(),
    };
    expect(verifyDevice(signDevice(upper))).toEqual(LINK);
  });

  it("rechaza valores ausentes o mal formados", () => {
    for (const v of [undefined, "", "abc", "a.b", "a.b.c", ".", `${b64(LINK)}.`]) {
      expect(verifyDevice(v), String(v)).toBeNull();
    }
  });

  it("una cookie v1 (sin equipo) ya no vale, aunque esté bien firmada", () => {
    const v1 = { v: 1, o: LINK.orgId, b: LINK.branchId, t: Date.now() };
    expect(verifyDevice(forge(v1, 1))).toBeNull();
    // Ni un contenido v1 firmado con el prefijo v2.
    expect(verifyDevice(forge(v1, 2))).toBeNull();
    // Ni un contenido v2 firmado con el prefijo v1.
    expect(verifyDevice(forge({ v: 2, o: LINK.orgId, b: LINK.branchId, d: LINK.deviceId, t: Date.now() }, 1))).toBeNull();
  });

  it("rechaza un contenido v2 bien firmado sin equipo o con un equipo inválido", () => {
    const base = { v: 2, o: LINK.orgId, b: LINK.branchId, t: Date.now() };
    // Solo minúsculas (como `o` y `b`): lo firmado siempre va normalizado.
    for (const d of [undefined, null, "", "x", 5, "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA"]) {
      expect(verifyDevice(forge({ ...base, d }, 2)), String(d)).toBeNull();
    }
    expect(verifyDevice(forge({ ...base, d: LINK.deviceId }, 2))).toEqual(LINK);
  });

  it("rechaza un contenido alterado aunque conserve la firma", () => {
    const [, sig] = signDevice(LINK).split(".");
    const forged = b64({ v: 2, o: "22222222-2222-4222-8222-222222222222", b: LINK.branchId, d: LINK.deviceId, t: Date.now() });
    expect(verifyDevice(`${forged}.${sig}`)).toBeNull();
    const otherDevice = b64({ v: 2, o: LINK.orgId, b: LINK.branchId, d: "66666666-6666-4666-8666-666666666666", t: Date.now() });
    expect(verifyDevice(`${otherDevice}.${sig}`)).toBeNull();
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

  it("no firma identificadores inválidos (negocio, sucursal o equipo)", () => {
    expect(() => signDevice({ ...LINK, orgId: "x" })).toThrow();
    expect(() => signDevice({ ...LINK, branchId: "x" })).toThrow();
    expect(() => signDevice({ ...LINK, deviceId: "x" })).toThrow();
    expect(() => signDevice({ orgId: LINK.orgId, branchId: LINK.branchId } as typeof LINK)).toThrow();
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
