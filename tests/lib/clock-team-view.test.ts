import { describe, expect, it } from "vitest";
import {
  newPinError,
  presentLate,
  presentSort,
  staffFormError,
  teamErrorKey,
  teamTabItems,
  teamTabs,
  clockPinInputProps,
} from "@/lib/clock/team-view";
import { canSeeTeamLink } from "@/lib/auth/nav-links";
import type { PresentRow } from "@/lib/clock/service";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";

const row = (over: Partial<PresentRow> = {}): PresentRow => ({
  staff_id: "s1",
  name: "Ana",
  role_title: null,
  entry_id: "e1",
  in_at: "2026-11-13T15:12:00Z", // 9:12 en America/Cancun (UTC-5)... sin importar la zona
  starts_at: "09:00",
  work_date: "2026-11-13",
  shift_start: "2026-11-13T15:00:00Z",
  inactive: false,
  ...over,
});

describe("teamTabs", () => {
  it("el dueño ve todo en orden", () => {
    expect(teamTabs(["clock.view", "clock.correct", "schedule.manage", "staff.manage", "clock.export"])).toEqual([
      "presentes",
      "checadas",
      "horarios",
      "resumen",
      "empleados",
    ]);
  });

  it("un gerente sin staff.manage no ve empleados", () => {
    expect(teamTabs(["clock.view", "schedule.manage"])).toEqual(["presentes", "checadas", "horarios", "resumen"]);
  });

  it("Horarios sigue al permiso de su página: se ve con clock.view (solo lectura sin schedule.manage)", () => {
    expect(teamTabs(["clock.view"])).toEqual(["presentes", "checadas", "horarios", "resumen"]);
  });

  it("sin clock.view no hay presentes, checadas, horarios ni resumen (la página de Horarios pide clock.view)", () => {
    expect(teamTabs(["schedule.manage"])).toEqual([]);
    expect(teamTabs(["staff.manage"])).toEqual(["empleados"]);
  });

  it("un cajero no ve nada y un valor que no es lista no concede nada", () => {
    expect(teamTabs(["order.manage", "shift.manage"])).toEqual([]);
    expect(teamTabs([])).toEqual([]);
    expect(teamTabs(undefined as unknown as string[])).toEqual([]);
  });
});

describe("clockPinInputProps", () => {
  it("no usa autoComplete off (lo ignoran en contraseñas) ni un name reconocible", () => {
    for (const name of ["clock-code-new", "clock-code-change"] as const) {
      const p = clockPinInputProps(name);
      expect(p.autoComplete).toBe("new-password");
      expect(p.name).toBe(name);
      expect(p.name).not.toMatch(/pass|pin|pwd/i);
      expect(p["data-1p-ignore"]).toBe("true");
      expect(p["data-lpignore"]).toBe("true");
    }
  });
});

describe("teamTabItems", () => {
  it("marca como listas solo las pantallas que ya existen", () => {
    const items = teamTabItems(["clock.view", "staff.manage"]);
    expect(items.map((i) => i.key)).toEqual(["presentes", "checadas", "horarios", "resumen", "empleados"]);
    expect(items.find((i) => i.key === "presentes")).toMatchObject({ href: "/equipo/presentes", ready: true });
    expect(items.find((i) => i.key === "empleados")).toMatchObject({ href: "/equipo/empleados", ready: true });
    expect(items.find((i) => i.key === "checadas")).toMatchObject({ href: "/equipo/checadas", ready: true });
    expect(teamTabItems(["clock.view"]).find((i) => i.key === "horarios")).toMatchObject({ href: "/equipo/horarios", ready: true });
    expect(items.find((i) => i.key === "resumen")).toMatchObject({ href: "/equipo/resumen", ready: true });
    // Con esto todas las pestañas están listas.
    expect(teamTabItems(["clock.view", "schedule.manage", "staff.manage"]).every((i) => i.ready)).toBe(true);
  });
});

describe("presentLate", () => {
  it("entrada 9:12 y turno 9:00: 12 minutos", () => {
    expect(presentLate(row(), "America/Cancun", 10)).toBe(12);
  });

  it("dentro de la tolerancia o antes del turno: 0", () => {
    expect(presentLate(row({ in_at: "2026-11-13T15:10:00Z" }), "America/Cancun", 10)).toBe(0);
    expect(presentLate(row({ in_at: "2026-11-13T14:50:00Z" }), "America/Cancun", 10)).toBe(0);
  });

  it("sin turno: null", () => {
    expect(presentLate(row({ starts_at: null, work_date: null, shift_start: null }), "America/Cancun", 10)).toBeNull();
  });

  it("usa el instante del inicio del turno, no la fecha de la entrada (turno nocturno)", () => {
    // Turno de ayer 22:00 (Cancun) = 03:00Z; entrada 22:25 = 03:25Z de hoy: 25 min tarde.
    const r = row({
      starts_at: "22:00",
      work_date: "2026-11-12",
      shift_start: "2026-11-13T03:00:00Z",
      in_at: "2026-11-13T03:25:00Z",
    });
    expect(presentLate(r, "America/Cancun", 10)).toBe(25);
  });

  it("minutos enteros hacia abajo y un instante inválido da null", () => {
    expect(presentLate(row({ in_at: "2026-11-13T15:12:59Z" }), "America/Cancun", 10)).toBe(12);
    expect(presentLate(row({ shift_start: "no-es-fecha" }), "America/Cancun", 10)).toBeNull();
  });
});

describe("presentSort", () => {
  it("las desactivadas primero, luego por hora de entrada y nombre", () => {
    const rows = [
      row({ staff_id: "a", name: "Zoe", in_at: "2026-11-13T15:00:00Z" }),
      row({ staff_id: "b", name: "Beto", in_at: "2026-11-13T14:00:00Z" }),
      row({ staff_id: "c", name: "Cleo", in_at: "2026-11-13T16:00:00Z", inactive: true }),
      row({ staff_id: "d", name: "Abel", in_at: "2026-11-13T14:00:00Z" }),
    ];
    expect(presentSort(rows).map((r) => r.staff_id)).toEqual(["c", "d", "b", "a"]);
    expect(rows[0].staff_id).toBe("a"); // no muta
  });
});

describe("staffFormError", () => {
  it("al crear exige nombre y PIN de 4 a 6 dígitos", () => {
    expect(staffFormError({ name: "Ana", pin: "1234", creating: true })).toBeNull();
    expect(staffFormError({ name: "  ", pin: "1234", creating: true })).toBe("name");
    expect(staffFormError({ name: "Ana", pin: null, creating: true })).toBe("pin");
    expect(staffFormError({ name: "Ana", pin: "123", creating: true })).toBe("pin");
    expect(staffFormError({ name: "Ana", pin: "1234567", creating: true })).toBe("pin");
    expect(staffFormError({ name: "Ana", pin: "12a4", creating: true })).toBe("pin");
  });

  it("al editar ignora el PIN", () => {
    expect(staffFormError({ name: "Ana", pin: null, creating: false })).toBeNull();
    expect(staffFormError({ name: "Ana", pin: "x", creating: false })).toBeNull();
    expect(staffFormError({ name: "", pin: null, creating: false })).toBe("name");
  });

  it("el nombre no pasa de 80 ni lleva caracteres de control", () => {
    expect(staffFormError({ name: "a".repeat(81), pin: "1234", creating: true })).toBe("name");
    expect(staffFormError({ name: "a".repeat(80), pin: "1234", creating: true })).toBeNull();
    expect(staffFormError({ name: "Ana\u0007", pin: "1234", creating: true })).toBe("name");
  });
});

describe("newPinError", () => {
  it("solo de 4 a 6 dígitos ASCII", () => {
    expect(newPinError("1234")).toBeNull();
    expect(newPinError("123456")).toBeNull();
    expect(newPinError("12345")).toBeNull();
    expect(newPinError("123")).toBe("pin");
    expect(newPinError("١٢٣٤")).toBe("pin");
    expect(newPinError("")).toBe("pin");
  });
});

describe("teamErrorKey", () => {
  it("un error conocido da su llave y lo demás cae en failed", () => {
    expect(teamErrorKey("conflict")).toBe("conflict");
    expect(teamErrorKey("no_device")).toBe("no_device");
    expect(teamErrorKey("raro")).toBe("failed");
  });
});

describe("canSeeTeamLink", () => {
  it("solo con clock.view", () => {
    expect(canSeeTeamLink(["clock.view"])).toBe(true);
    expect(canSeeTeamLink(["staff.manage", "schedule.manage"])).toBe(false);
    expect(canSeeTeamLink([])).toBe(false);
    expect(canSeeTeamLink(undefined as unknown as string[])).toBe(false);
  });
});

describe("textos de /equipo", () => {
  const get = (m: typeof es, path: string) =>
    path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], m);

  it("los nombres de los permisos nuevos existen en es y en", () => {
    for (const key of ["clock.view", "clock.correct", "clock.export", "schedule.manage"]) {
      expect(typeof get(es, `settings.permissions.names.${key}`)).toBe("string");
      expect(typeof get(en, `settings.permissions.names.${key}`)).toBe("string");
    }
  });

  it("el enlace del inicio y las pestañas existen en es y en", () => {
    for (const path of [
      "dashboard.teamLink",
      "equipo.nav.presentes",
      "equipo.nav.checadas",
      "equipo.nav.horarios",
      "equipo.nav.resumen",
      "equipo.nav.empleados",
      "equipo.staff.pinTaken",
      "equipo.present.title",
    ]) {
      expect(typeof get(es, path), path).toBe("string");
      expect(typeof get(en, path), path).toBe("string");
    }
  });
});
