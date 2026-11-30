import { describe, expect, it } from "vitest";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";

function flatten(obj: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === "object"
      ? flatten(v as Record<string, unknown>, `${prefix}${k}.`)
      : [`${prefix}${k}`],
  );
}

describe("mensajes", () => {
  it("es y en tienen las mismas claves", () => {
    expect(flatten(es).sort()).toEqual(flatten(en).sort());
  });

  it("incluye las claves iniciales", () => {
    expect(flatten(es)).toEqual(
      expect.arrayContaining([
        "common.login",
        "common.logout",
        "common.theme",
        "common.language",
      ]),
    );
  });
});

describe("menú de Inventario", () => {
  it("el grupo y las tres pestañas tienen su nombre en es y en", () => {
    expect(es.nav.groups).toMatchObject({ inventario: "Inventario" });
    expect(en.nav.groups).toMatchObject({ inventario: "Inventory" });
    expect(es.nav.items).toMatchObject({
      inventario_insumos: "Insumos y precios",
      inventario_recetas: "Recetas",
      inventario_costos: "Costos y márgenes",
    });
    expect(en.nav.items).toMatchObject({
      inventario_insumos: "Items and prices",
      inventario_recetas: "Recipes",
      inventario_costos: "Costs and margins",
    });
  });
});

describe("pantalla del PIN de autorización", () => {
  it("cada error que devuelve la acción tiene texto en es y en", () => {
    for (const key of ["unauthenticated", "forbidden", "invalid", "failed", "wrong_password"]) {
      const get = (m: typeof es) => (m.settings.authPin.errors as Record<string, string>)[key];
      expect(typeof get(es)).toBe("string");
      expect(typeof get(en)).toBe("string");
    }
  });
});

describe("pantalla de propinas", () => {
  it("cada error de la capa de cuentas tiene texto en es y en", async () => {
    const { ORDER_ERROR_KEYS } = await import("@/lib/orders/errors");
    for (const m of [es, en]) {
      const errors = m.settings.tips.errors as Record<string, string>;
      for (const key of ORDER_ERROR_KEYS) expect(typeof errors[key]).toBe("string");
    }
  });

  it("cada problema de tipConfigError tiene texto en es y en", () => {
    for (const m of [es, en]) {
      const problems = m.settings.tips.areas.problems as Record<string, string>;
      for (const key of ["sum", "no_active", "name", "duplicate"]) {
        expect(typeof problems[key]).toBe("string");
      }
    }
  });
});

describe("reloj checador y equipo (Bloque 4)", () => {
  it("cada error de punchAction tiene texto en es y en", async () => {
    const { PUNCH_FAILURES } = await import("@/lib/clock/punch");
    for (const m of [es, en] as Record<string, unknown>[]) {
      const errors = (m.checador as { errors: Record<string, string> }).errors;
      for (const key of PUNCH_FAILURES) expect(typeof errors[key], key).toBe("string");
    }
  });

  it("cada error de las acciones de /equipo tiene texto en es y en", async () => {
    const { ORDER_ERROR_KEYS } = await import("@/lib/orders/errors");
    for (const m of [es, en] as Record<string, unknown>[]) {
      const errors = (m.equipo as { errors: Record<string, string> }).errors;
      for (const key of ORDER_ERROR_KEYS) expect(typeof errors[key], key).toBe("string");
    }
  });
});

describe("pantalla de cocina y su ajuste", () => {
  it("cada error de la capa de cuentas tiene texto en es y en", async () => {
    const { ORDER_ERROR_KEYS } = await import("@/lib/orders/errors");
    for (const m of [es, en] as Record<string, unknown>[]) {
      const errors = (m.cocina as { errors: Record<string, string> }).errors;
      for (const key of ORDER_ERROR_KEYS) expect(typeof errors[key], key).toBe("string");
    }
  });

  it("estados, urgencias y botones de la tarjeta tienen texto", async () => {
    const { KITCHEN_STATUSES, nextAction, undoAction } = await import("@/lib/kitchen/board");
    for (const m of [es, en] as Record<string, unknown>[]) {
      const k = m.cocina as {
        card: { status: Record<string, string>; urgency: Record<string, string> };
        actions: Record<string, string>;
      };
      for (const s of KITCHEN_STATUSES) {
        expect(typeof k.card.status[s], s).toBe("string");
        for (const a of [nextAction(s), undoAction(s)]) {
          if (!a) continue;
          expect(typeof k.actions[a.labelKey], a.labelKey).toBe("string");
          expect(typeof k.actions[`${a.labelKey}Label`], `${a.labelKey}Label`).toBe("string");
        }
      }
      for (const u of ["normal", "late", "overdue"]) expect(typeof k.card.urgency[u], u).toBe("string");
    }
  });

  it("el ajuste explica cada modalidad y cada error de guardar", async () => {
    const { KITCHEN_MODES } = await import("@/lib/kitchen/config");
    for (const m of [es, en] as Record<string, unknown>[]) {
      const s = (m.settings as { cocina: { modes: Record<string, { title: string; hint: string }>; errors: Record<string, string> } }).cocina;
      for (const mode of KITCHEN_MODES) {
        expect(typeof s.modes[mode].title, mode).toBe("string");
        expect(typeof s.modes[mode].hint, mode).toBe("string");
      }
      for (const key of ["invalid", "forbidden", "unauthenticated", "failed"]) expect(typeof s.errors[key], key).toBe("string");
    }
  });
});
