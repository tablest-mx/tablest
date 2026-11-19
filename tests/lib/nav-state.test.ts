import { describe, expect, it } from "vitest";
import { isGroupOpen, NAV_STATE_KEY, parseNavState, serializeNavState, toggleGroup } from "@/lib/nav/state";

describe("estado abierto/cerrado de los grupos", () => {
  it("sin elección propia, solo el grupo activo está abierto", () => {
    expect(isGroupOpen({}, "ventas", "ventas")).toBe(true);
    expect(isGroupOpen({}, "reportes", "ventas")).toBe(false);
    expect(isGroupOpen({}, "reportes", null)).toBe(false);
  });

  it("la elección del usuario manda sobre el grupo activo", () => {
    expect(isGroupOpen({ ventas: false }, "ventas", "ventas")).toBe(false);
    expect(isGroupOpen({ reportes: true }, "reportes", "ventas")).toBe(true);
  });

  it("toggleGroup abre y cierra sin mutar el estado", () => {
    const s0 = {};
    const s1 = toggleGroup(s0, "ventas", "ventas");
    expect(s1).toEqual({ ventas: false });
    expect(s0).toEqual({});
    expect(toggleGroup(s1, "ventas", "ventas")).toEqual({ ventas: true });
    expect(toggleGroup({}, "equipo", "ventas")).toEqual({ equipo: true });
  });

  it("parseNavState tolera nulos, JSON roto y valores que no son booleanos", () => {
    expect(parseNavState(null)).toEqual({});
    expect(parseNavState("")).toEqual({});
    expect(parseNavState("{no es json")).toEqual({});
    expect(parseNavState("[1,2]")).toEqual({});
    expect(parseNavState('"texto"')).toEqual({});
    expect(parseNavState("null")).toEqual({});
    expect(parseNavState('{"ventas":true,"x":"si","y":1,"z":false}')).toEqual({ ventas: true, z: false });
  });

  it("serializa y vuelve a leer el mismo estado; ignora claves peligrosas", () => {
    const s = { ventas: true, equipo: false };
    expect(parseNavState(serializeNavState(s))).toEqual(s);
    expect(Object.keys(parseNavState('{"__proto__":true,"a":true}'))).toEqual(["a"]);
    expect(NAV_STATE_KEY).toMatch(/nav/);
  });
});
