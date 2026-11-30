import { readFileSync } from "node:fs";
import { createElement as h, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";
import RoundPrintStatus from "@/app/caja/cuenta/[id]/_components/RoundPrintStatus";
import { visiblePrintStatus } from "@/lib/print/round-status";

const provide = (node: ReactNode, locale: "es" | "en" = "es") =>
  renderToString(h(NextIntlClientProvider, { locale, messages: locale === "es" ? es : en, children: node }));
const read = (p: string) => readFileSync(p, "utf8");
const JOB = "44444444-4444-4444-8444-444444444444";
const base = { round: 2, jobId: JOB, reprint: false, stationName: "Cocina", online: true } as const;
const noop = () => {};

describe("RoundPrintStatus", () => {
  it("muestra cada estado con texto en es", () => {
    const text = (state: "pending" | "printing" | "printed" | "failed", online = true) =>
      provide(h(RoundPrintStatus, { entry: { ...base, state, online }, onRetry: noop }));
    expect(text("pending")).toContain("En cola");
    expect(text("pending", false)).toContain("Estación sin conexión");
    expect(text("printing")).toContain("Imprimiendo");
    expect(text("printed")).toContain("Impreso");
    expect(text("failed")).toContain("Falló");
  });
  it("solo Falló ofrece Reintentar", () => {
    const html = (state: "pending" | "failed") => provide(h(RoundPrintStatus, { entry: { ...base, state }, onRetry: noop }));
    expect(html("failed")).toContain("Reintentar");
    expect(html("failed")).toContain("<button");
    expect(html("pending")).not.toContain("<button");
  });
  it("en inglés", () => {
    const html = provide(h(RoundPrintStatus, { entry: { ...base, state: "failed" }, onRetry: noop }), "en");
    expect(html).toContain("Failed");
    expect(html).toContain("Retry");
  });
});

describe("visiblePrintStatus", () => {
  const entries = [{ ...base, state: "printed" as const }];
  it("devuelve el estado de la ronda", () => {
    expect(visiblePrintStatus(entries, null, 2)?.state).toBe("printed");
    expect(visiblePrintStatus(entries, null, 3)).toBeNull();
  });
  it("si la ronda fue a la pantalla de cocina no muestra estado de impresión", () => {
    const kitchen = { mode: "screen" as const, rounds: [{ round: 2, status: "new" as const }] };
    expect(visiblePrintStatus(entries, kitchen, 2)).toBeNull();
  });
});

describe("pantallas: sin impresión local de comandas", () => {
  const account = read("src/app/caja/cuenta/[id]/_components/AccountScreen.tsx");
  it("enviar ya no imprime la comanda por el flujo local", () => {
    expect(account).not.toContain("printComandaIfPrinter");
    expect(account).not.toMatch(/\bprint\(comandaUrl/);
  });
  it("reimprimir y reintentar usan las acciones de estación; Imprimir cuenta exige payment.take", () => {
    expect(account).toContain("reprintRoundAction");
    expect(account).toContain("retryJobAction");
    expect(account).toContain('permissions.includes("payment.take")');
    expect(account).toMatch(/canTakePayment && isOpen && hasActiveLines/);
  });
  it("el cobro tampoco imprime la comanda local (la cola ya la creó)", () => {
    expect(read("src/app/caja/cuenta/[id]/cobrar/_components/CheckoutScreen.tsx")).not.toContain("paidComandaUrl");
  });
});

describe("textos print.status", () => {
  it("es y en tienen las mismas llaves y las del plan", () => {
    expect(Object.keys(es.print.status).sort()).toEqual(Object.keys(en.print.status).sort());
    for (const k of ["queued", "offline", "printing", "printed", "failed", "retry"]) {
      expect(Object.keys(es.print.status)).toContain(k);
    }
  });
});
