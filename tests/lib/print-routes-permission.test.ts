import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ticketPermissions } from "@/lib/print/permissions";

const read = (p: string) => readFileSync(p, "utf8");

describe("permisos de las rutas /imprimir/*", () => {
  it("cuenta y recibo exigen solo payment.take", () => {
    expect(ticketPermissions("cuenta")).toEqual(["payment.take"]);
    expect(ticketPermissions("recibo")).toEqual(["payment.take"]);
  });
  it("la comanda sigue con order.manage (y payment.take como antes)", () => {
    expect(ticketPermissions("comanda")).toEqual(["order.manage", "payment.take"]);
  });
  it("la prueba no usa permisos de cuenta", () => {
    expect(ticketPermissions("prueba")).toEqual([]);
  });
  it("load.ts decide el contexto con ticketPermissions", () => {
    const load = read("src/lib/print/load.ts");
    expect(load).toContain("ticketPermissions(kind)");
    expect(load).not.toContain('kind === "recibo") return requireOrderCtx');
  });
});
