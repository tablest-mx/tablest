import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";
import StationStatus, { type StationStatusProps } from "@/app/estacion/_components/StationStatus";
import { pruebaUrl } from "@/lib/print/frame";
import { activeGroupId } from "@/lib/nav/active";


const base: StationStatusProps = {
  stationName: "Cocina",
  connection: "ok",
  paused: false,
  busy: false,
  pendingCount: 0,
  printedCount: 0,
  lastPrinted: null,
  errors: [],
  canTest: true,
  onRetry: () => {},
  onTest: () => {},
  timeZone: "UTC",
};

const render = (props: Partial<StationStatusProps>, locale: "es" | "en" = "es") =>
  renderToString(
    h(NextIntlClientProvider, {
      locale,
      messages: locale === "es" ? es : en,
      children: h(StationStatus, { ...base, ...props }),
    }),
  );

describe("StationStatus", () => {
  it("muestra el nombre, En línea y el aviso de --kiosk-printing con la guía", () => {
    const html = render({});
    expect(html).toContain("Cocina");
    expect(html).toContain("En línea");
    expect(html).toContain("--kiosk-printing");
    expect(html).toContain("docs/IMPRESION_CAJA.md");
    expect(html).toContain("Imprimir prueba");
  });

  it("sin conexión, en pausa e imprimiendo se distinguen", () => {
    expect(render({ connection: "error" })).toContain("Sin conexión con el servidor");
    expect(render({ paused: true })).toContain("En pausa");
    expect(render({ busy: true, pendingCount: 1 })).toContain("Imprimiendo");
    expect(render({ busy: true, pendingCount: 1 })).toContain("Pendientes: 1");
  });

  it("último impreso y errores con Reintentar", () => {
    const html = render({
      lastPrinted: { jobId: "a", round: 3, at: Date.UTC(2026, 10, 30, 18, 5) },
      errors: [{ jobId: "j1", round: 2 }],
    });
    expect(html).toContain("ronda 3");
    expect(html).toContain("18:05");
    expect(html).toContain("ronda 2");
    expect(html).toContain("Reintentar");
  });

  it("sin errores no hay sección de errores; sin permiso de prueba no hay botón", () => {
    const html = render({ canTest: false });
    expect(html).not.toContain("Reintentar");
    expect(html).not.toContain("Imprimir prueba");
  });

  it("en inglés", () => {
    expect(render({}, "en")).toContain("Online");
  });
});

describe("pantalla de estación: cableado", () => {
  it("la prueba usa pruebaUrl del negocio", () => {
    expect(pruebaUrl("o1")).toBe("/imprimir/prueba?org=o1");
    expect(readFileSync("src/app/estacion/_components/StationRunner.tsx", "utf8")).toContain("pruebaUrl(");
  });

  it("la ruta cuelga del grupo Ventas del menú", () => {
    expect(activeGroupId("/estacion")).toBe("ventas");
  });

  it("los textos viven en print.station de es y en con las mismas llaves", () => {
    const keys = (o: unknown, p = ""): string[] =>
      typeof o === "object" && o !== null
        ? Object.entries(o).flatMap(([k, v]) => keys(v, `${p}${k}.`))
        : [p];
    expect(keys((es as { print: { station: unknown } }).print.station).sort()).toEqual(
      keys((en as { print: { station: unknown } }).print.station).sort(),
    );
  });

  it("la página exige el contexto de impresión y nunca monta el ciclo sin estación", () => {
    const page = readFileSync("src/app/estacion/page.tsx", "utf8");
    expect(page).toContain("requirePrintCtx");
    expect(page).toContain("listStations");
    expect(page).toContain("noStation");
  });
});
