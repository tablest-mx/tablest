import { describe, expect, it } from "vitest";
import { decideRoute } from "@/lib/auth/routing";
import { formatLastSeen } from "@/lib/devices/view";

const TZ = "America/Cancun"; // UTC-5 sin horario de verano
const NOW = new Date("2026-11-17T20:00:00Z"); // 15:00 del 17 nov en Cancún

describe("formatLastSeen", () => {
  it("nunca", () => {
    expect(formatLastSeen(null, NOW, "es", TZ)).toBe("Nunca");
    expect(formatLastSeen(null, NOW, "en", TZ)).toBe("Never");
  });
  it("hoy con hora", () => {
    expect(formatLastSeen("2026-11-17T15:32:00Z", NOW, "es", TZ)).toBe("hoy 10:32");
    expect(formatLastSeen("2026-11-17T15:32:00Z", NOW, "en", TZ)).toBe("today 10:32");
  });
  it("ayer según la zona del negocio, no la del servidor", () => {
    // 02:00 UTC del 17 es 21:00 del 16 en Cancún: ayer.
    expect(formatLastSeen("2026-11-17T02:00:00Z", NOW, "es", TZ)).toBe("ayer");
    expect(formatLastSeen("2026-11-16T20:00:00Z", NOW, "en", TZ)).toBe("yesterday");
  });
  it("más antiguo: día y mes; con año si es de otro año", () => {
    expect(formatLastSeen("2026-11-12T18:00:00Z", NOW, "es", TZ)).toBe("12 nov");
    expect(formatLastSeen("2026-11-12T18:00:00Z", NOW, "en", TZ)).toBe("Nov 12");
    expect(formatLastSeen("2025-03-05T18:00:00Z", NOW, "es", TZ)).toBe("5 mar 2025");
  });
  it("fecha futura o texto inválido no revienta", () => {
    expect(formatLastSeen("2026-11-18T20:00:00Z", NOW, "es", TZ)).toBe("hoy 15:00");
    expect(formatLastSeen("basura", NOW, "es", TZ)).toBe("Nunca");
  });
});

describe("ruta /dispositivos", () => {
  const ORG = "11111111-1111-4111-8111-111111111111";
  it("sin sesión va a /login; en caja vinculada y bloqueada, a la pantalla de PIN", () => {
    expect(decideRoute({ pathname: "/dispositivos", hasUser: false, deviceOrgId: null })?.redirect).toBe("/login");
    expect(decideRoute({ pathname: "/dispositivos", hasUser: false, deviceOrgId: ORG })?.redirect).toBe("/caja/unlock");
  });
  it("con sesión de correo pasa; una cuenta de empleado sin su caja se cierra", () => {
    expect(decideRoute({ pathname: "/dispositivos", hasUser: true, deviceOrgId: null })).toBeNull();
    expect(
      decideRoute({ pathname: "/dispositivos", hasUser: true, deviceOrgId: null, staffAccount: true, staffOrgId: ORG }),
    ).toEqual({ redirect: "/login", signOut: true });
  });
});
