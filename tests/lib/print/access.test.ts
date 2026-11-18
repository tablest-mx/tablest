import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decideRoute } from "@/lib/auth/routing";

const ORG = "11111111-1111-4111-8111-111111111111";
const PATHS = [
  `/imprimir/comanda/${ORG}/1`,
  `/imprimir/cuenta/${ORG}`,
  `/imprimir/recibo/${ORG}`,
];
const read = (p: string) => readFileSync(p, "utf8");

describe("rutas /imprimir/*: sesión", () => {
  it("sin sesión van a /login; en caja vinculada y bloqueada, a la pantalla de PIN", () => {
    for (const pathname of PATHS) {
      expect(decideRoute({ pathname, hasUser: false, deviceOrgId: null })?.redirect).toBe("/login");
      expect(decideRoute({ pathname, hasUser: false, deviceOrgId: ORG })?.redirect).toBe("/caja/unlock");
    }
  });
  it("con sesión de caja pasan; una cuenta de empleado sin su caja se cierra", () => {
    for (const pathname of PATHS) {
      expect(decideRoute({ pathname, hasUser: true, deviceOrgId: ORG })).toBeNull();
      expect(
        decideRoute({ pathname, hasUser: true, deviceOrgId: null, staffAccount: true, staffOrgId: ORG }),
      ).toEqual({ redirect: "/login", signOut: true });
    }
  });
});

describe("rutas /imprimir/*: permiso (mismo que la pantalla que las abre)", () => {
  const load = read("src/lib/print/load.ts");
  it("el servidor exige sesión de caja y permiso antes de leer nada", () => {
    expect(load).toContain('import "server-only"');
    expect(load).toContain('requireOrderCtx("order.manage")');
    expect(load).toContain('requireOrderCtx("payment.take")');
  });
  it("el recibo exige payment.take (no cae a order.manage)", () => {
    const receipt = load.slice(load.indexOf("async function ctxFor"));
    expect(receipt).toMatch(/recibo[\s\S]*payment\.take/);
  });
});

describe("disparo de impresión: solo en el cliente", () => {
  it("usePrint y TicketView son módulos de cliente", () => {
    expect(read("src/app/imprimir/_components/usePrint.ts").startsWith('"use client"')).toBe(true);
    expect(read("src/app/imprimir/_components/TicketView.tsx").startsWith('"use client"')).toBe(true);
  });
  it("usePrint no toca el documento fuera del navegador", () => {
    expect(read("src/app/imprimir/_components/usePrint.ts")).toMatch(/typeof document === "undefined"/);
  });
  it("TicketView imprime al montar (efecto) y se puede desactivar con autoPrint", () => {
    const src = read("src/app/imprimir/_components/TicketView.tsx");
    expect(src).toMatch(/autoPrint/);
    expect(src).toMatch(/useEffect/);
    expect(src).toMatch(/window\.print\(\)/);
  });
});
