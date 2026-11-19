import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import TicketView from "@/app/imprimir/_components/TicketView";
import { initialLogoState, LOGO_WAIT_MS, logoEvent, logoWaitMs, readyToPrint } from "@/lib/print/logo-wait";

/** Personalización (revisión, G7): espera del logo antes de imprimir, con comportamiento real. */

const URL = "https://example.test/mono.png";

describe("espera del logo (lógica pura de TicketView)", () => {
  it("sin logo: se imprime de inmediato, sin temporizador", () => {
    for (const url of [null, undefined, ""]) {
      const s = initialLogoState(url);
      expect(readyToPrint(s)).toBe(true);
      expect(logoWaitMs(s)).toBeNull();
    }
  });

  it("con logo: espera; al cargar imprime a su tamaño natural en mm", () => {
    const s = initialLogoState(URL);
    expect(readyToPrint(s)).toBe(false);
    expect(logoWaitMs(s)).toBe(5000);
    const loaded = logoEvent(s, { type: "load", naturalWidth: 200 });
    expect(loaded).toEqual({ state: "ready", mm: 25 });
    expect(readyToPrint(loaded)).toBe(true);
    expect(logoWaitMs(loaded)).toBeNull();
  });

  it("si la imagen falla (onError): sigue sin logo", () => {
    const failed = logoEvent(initialLogoState(URL), { type: "error" });
    expect(failed).toEqual({ state: "failed", mm: null });
    expect(readyToPrint(failed)).toBe(true);
  });

  it("si tarda más de 5 s: sigue sin logo; un tiempo agotado tardío no quita un logo ya cargado", () => {
    expect(LOGO_WAIT_MS).toBe(5000);
    const s = initialLogoState(URL);
    expect(logoEvent(s, { type: "timeout" })).toEqual({ state: "failed", mm: null });
    const loaded = logoEvent(s, { type: "load", naturalWidth: 384 });
    expect(logoEvent(loaded, { type: "timeout" })).toBe(loaded);
    // Y una carga que llega después del tiempo agotado no lo revive (ya se imprimió sin él).
    const late = logoEvent(logoEvent(s, { type: "timeout" }), { type: "load", naturalWidth: 384 });
    expect(late.state).toBe("failed");
  });

  it("con temporizadores reales simulados: a los 5 s exactos se libera la impresión", () => {
    vi.useFakeTimers();
    try {
      let state = initialLogoState(URL);
      const wait = logoWaitMs(state)!;
      setTimeout(() => (state = logoEvent(state, { type: "timeout" })), wait);
      vi.advanceTimersByTime(4999);
      expect(readyToPrint(state)).toBe(false);
      vi.advanceTimersByTime(1);
      expect(readyToPrint(state)).toBe(true);
      expect(state.state).toBe("failed");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("cambio de papel 80 → 58 mm", () => {
  it("el mismo logo (≤ 384 puntos) sale al mismo tamaño en los dos papeles; uno viejo de 576 se limita a 48 mm", () => {
    const s = initialLogoState(URL);
    for (const w of [120, 384]) {
      expect(logoEvent(s, { type: "load", naturalWidth: w }).mm).toBe(w / 8);
    }
    expect(logoEvent(s, { type: "load", naturalWidth: 576 }).mm).toBe(48);
  });

  it("TicketView a 80 y a 58 mm: @page del papel, logo centrado y sin escalar más allá del papel", () => {
    for (const widthMm of [80, 58] as const) {
      const html = renderToString(
        h(TicketView, { lines: [{ text: "Hola", align: "center" }], widthMm, autoPrint: false, logoUrl: URL }),
      );
      expect(html).toContain(`size: ${widthMm}mm auto`);
      expect(html).toContain('data-ticket-logo=""');
      expect(html).toMatch(/\.ticket-logo \{[^}]*margin: 0 auto[^}]*max-width: 100%[^}]*image-rendering: pixelated/);
    }
  });

  it("TicketView sin logo: no dibuja imagen", () => {
    const html = renderToString(
      h(TicketView, { lines: [{ text: "Hola", align: "left" }], widthMm: 58, autoPrint: false, logoUrl: null }),
    );
    expect(html).not.toContain("<img");
  });
});
