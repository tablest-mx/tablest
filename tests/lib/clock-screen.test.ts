import { describe, expect, it } from "vitest";
import { clockScreen } from "@/lib/clock/screen";

describe("qué muestra /checador", () => {
  it("sin vinculación pide vincular, con o sin sesión", () => {
    expect(clockScreen({ hasDevice: false, timezone: null, signedIn: false })).toBe("no_device");
    expect(clockScreen({ hasDevice: false, timezone: null, signedIn: true })).toBe("no_device");
  });

  it("vinculación sin sucursal válida avisa que el enlace no sirve", () => {
    expect(clockScreen({ hasDevice: true, timezone: null, signedIn: false })).toBe("invalid_link");
  });

  it("con una sesión abierta NO muestra el teclado: pide cerrarla primero", () => {
    expect(clockScreen({ hasDevice: true, timezone: "America/Cancun", signedIn: true })).toBe("signed_in");
  });

  it("solo sin sesión y con la sucursal vinculada muestra el teclado", () => {
    expect(clockScreen({ hasDevice: true, timezone: "America/Cancun", signedIn: false })).toBe("pad");
  });

  it("el teclado nunca aparece con sesión, sea cual sea el resto", () => {
    for (const hasDevice of [true, false]) {
      for (const timezone of [null, "America/Cancun"]) {
        expect(clockScreen({ hasDevice, timezone, signedIn: true })).not.toBe("pad");
      }
    }
  });
});
