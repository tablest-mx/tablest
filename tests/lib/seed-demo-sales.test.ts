import { describe, expect, it } from "vitest";
import { assertLocalDbUrl, refundMinute } from "../../scripts/seed/demo-sales";

describe("ventas de demostración: la base debe ser local (G8a)", () => {
  it("acepta la base local por nombre o dirección", () => {
    for (const url of [
      "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
      "postgresql://postgres:postgres@localhost:54322/postgres",
      "postgres://postgres:postgres@[::1]:54322/postgres",
    ]) {
      expect(() => assertLocalDbUrl(url), url).not.toThrow();
    }
  });
  it("rechaza un servidor remoto", () => {
    expect(() => assertLocalDbUrl("postgresql://u:p@db.abc.supabase.co:5432/postgres")).toThrow(/solo corre contra Supabase local/);
  });
  it("rechaza ?host= y ?hostaddr= aunque la URL diga 127.0.0.1 (se saltaban la revisión)", () => {
    for (const url of [
      "postgresql://u:p@127.0.0.1:54322/postgres?host=db.abc.supabase.co",
      "postgresql://u:p@127.0.0.1:54322/postgres?hostaddr=10.0.0.5",
      "postgresql://u:p@127.0.0.1:54322/postgres?sslmode=disable&HOST=db.abc.supabase.co",
      "postgresql://u:p@localhost/postgres?host=%2Fvar%2Frun%2Fpostgresql",
      "postgresql:///postgres?host=db.abc.supabase.co",
    ]) {
      expect(() => assertLocalDbUrl(url), url).toThrow(/solo corre contra Supabase local/);
    }
  });
  it("una URL que no se puede leer también se rechaza", () => {
    expect(() => assertLocalDbUrl("")).toThrow();
    expect(() => assertLocalDbUrl("no es una url")).toThrow();
  });
});

describe("ventas de demostración: un reembolso nunca es anterior a su venta (G8c)", () => {
  const sale = { date: "2026-11-10", closedAt: 20 * 60 + 50 }; // 20:50
  it("venta del mismo día: al menos 5 minutos después del cobro, hasta las 21:45", () => {
    expect(refundMinute(14 * 60, sale, "2026-11-10")).toBe(20 * 60 + 55);
    expect(refundMinute(21 * 60 + 30, sale, "2026-11-10")).toBe(21 * 60 + 30);
    expect(refundMinute(14 * 60, { date: "2026-11-10", closedAt: 21 * 60 + 30 }, "2026-11-10")).toBe(21 * 60 + 35);
    expect(refundMinute(14 * 60, { date: "2026-11-10", closedAt: 21 * 60 + 44 }, "2026-11-10")).toBe(21 * 60 + 45);
  });
  it("venta de un día anterior: la hora sorteada", () => {
    expect(refundMinute(14 * 60, sale, "2026-11-11")).toBe(14 * 60);
  });
});
