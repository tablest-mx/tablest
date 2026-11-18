import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Detalles de accesibilidad y textos de la pantalla y los ajustes de cocina (revisión G6). */
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const es = JSON.parse(read("src/i18n/messages/es.json"));
const en = JSON.parse(read("src/i18n/messages/en.json"));

describe("pantalla de cocina", () => {
  it("el contador de pedidos pendientes se anuncia con aria-live polite", () => {
    const board = read("src/app/cocina/_components/KitchenBoard.tsx");
    expect(board).toMatch(/<p aria-live="polite"[^>]*>\{t\("openCount"/);
  });

  it("la hora de 'Lista' en la franja de entregadas va en text-base (legible a distancia)", () => {
    const view = read("src/app/cocina/_components/KitchenCardView.tsx");
    expect(view).toMatch(/<p className="tnum text-base text-ink-2">\s*\{t\("card\.status\.ready"\)\}/);
  });

  it("el sondeo descarta un resultado viejo antes de tocar 'sin conexión' (pollDecision)", () => {
    const board = read("src/app/cocina/_components/KitchenBoard.tsx");
    const body = board.slice(board.indexOf("usePolling("));
    expect(body.indexOf("pollDecision(")).toBeGreaterThan(-1);
    expect(body.indexOf("pollDecision(")).toBeLessThan(body.indexOf("setOffline("));
  });
});

describe("aviso al cambiar de modalidad en /settings/cocina", () => {
  it("existe en es y en para los dos destinos", () => {
    for (const msgs of [es, en]) {
      expect(typeof msgs.settings.cocina.changeNotice.screen).toBe("string");
      expect(typeof msgs.settings.cocina.changeNotice.printer).toBe("string");
    }
    expect(es.settings.cocina.changeNotice.screen).toMatch(/no se imprimen solas/);
    expect(es.settings.cocina.changeNotice.screen).toMatch(/ventas directas/i);
    expect(es.settings.cocina.changeNotice.printer).toMatch(/siguen en la tablet/);
    expect(en.settings.cocina.changeNotice.screen).toMatch(/not printed automatically/);
    expect(en.settings.cocina.changeNotice.printer).toMatch(/stay on the tablet/);
  });

  it("el formulario lo muestra solo cuando la modalidad elegida difiere de la guardada", () => {
    const form = read("src/app/settings/cocina/_components/KitchenSettingsForm.tsx");
    expect(form).toMatch(/\{dirty && \(/);
    expect(form).toMatch(/t\(`changeNotice\.\$\{mode\}`\)/);
  });
});
