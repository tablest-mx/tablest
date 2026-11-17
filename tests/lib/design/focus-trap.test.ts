import { describe, expect, it } from "vitest";
import { isTabbable, nextFocusIndex } from "@/lib/design/focus-trap";

describe("nextFocusIndex", () => {
  it("Tab en el último vuelve al primero", () => {
    expect(nextFocusIndex(3, 2, false)).toBe(0);
  });
  it("Mayús+Tab en el primero va al último", () => {
    expect(nextFocusIndex(3, 0, true)).toBe(2);
  });
  it("en medio deja que el navegador avance (null)", () => {
    expect(nextFocusIndex(3, 1, false)).toBeNull();
    expect(nextFocusIndex(3, 1, true)).toBeNull();
    expect(nextFocusIndex(3, 0, false)).toBeNull();
    expect(nextFocusIndex(3, 2, true)).toBeNull();
  });
  it("con el foco fuera de la lista (p. ej. el contenedor) entra por el borde", () => {
    expect(nextFocusIndex(3, -1, false)).toBe(0);
    expect(nextFocusIndex(3, -1, true)).toBe(2);
  });
  it("con un solo control se queda en él", () => {
    expect(nextFocusIndex(1, 0, false)).toBe(0);
    expect(nextFocusIndex(1, 0, true)).toBe(0);
  });
  it("sin controles el foco se queda en el contenedor (-1)", () => {
    expect(nextFocusIndex(0, -1, false)).toBe(-1);
    expect(nextFocusIndex(0, -1, true)).toBe(-1);
  });
});

describe("isTabbable", () => {
  const ok = { disabled: false, hidden: false, tabIndex: 0, visible: true };
  it("un control normal sí", () => {
    expect(isTabbable(ok)).toBe(true);
  });
  it("desactivado (también dentro de un fieldset desactivado) no", () => {
    expect(isTabbable({ ...ok, disabled: true })).toBe(false);
  });
  it("oculto (hidden/inert) no", () => {
    expect(isTabbable({ ...ok, hidden: true })).toBe(false);
  });
  it("tabindex negativo no", () => {
    expect(isTabbable({ ...ok, tabIndex: -1 })).toBe(false);
  });
  it("no visible (display:none, visibility:hidden) no", () => {
    expect(isTabbable({ ...ok, visible: false })).toBe(false);
  });
});
