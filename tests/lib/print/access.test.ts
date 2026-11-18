import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decideRoute } from "@/lib/auth/routing";

const ORG = "11111111-1111-4111-8111-111111111111";
const PATHS = [`/imprimir/comanda/${ORG}/1`, `/imprimir/cuenta/${ORG}`, `/imprimir/recibo/${ORG}`];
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
        decideRoute({
          pathname,
          hasUser: true,
          deviceOrgId: null,
          staffAccount: true,
          staffOrgId: ORG,
        }),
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
  it("el gestor vive fuera de las pantallas: encola y no quita marcos al desmontar", () => {
    const hook = read("src/app/imprimir/_components/usePrint.ts");
    expect(hook).toContain("enqueue");
    expect(hook).not.toMatch(/useEffect\(\s*\(\)\s*=>\s*cleanup/);
    const manager = read("src/app/imprimir/_components/print-manager.ts");
    expect(manager).toContain("createPrintQueue");
    expect(manager).toMatch(/typeof document === "undefined"/);
  });
  it("el aviso de impresión fallida es global (layout raíz), no de una pantalla", () => {
    expect(read("src/app/layout.tsx")).toContain("<PrintNotice");
    for (const f of [
      "src/app/caja/cuenta/[id]/_components/AccountScreen.tsx",
      "src/app/caja/venta/[id]/_components/SaleReceipt.tsx",
      "src/app/settings/impresion/_components/PrintSettingsForm.tsx",
    ]) {
      expect(read(f)).not.toContain("PrintFailed");
    }
  });
  it("TicketView imprime al montar (efecto) y se puede desactivar con autoPrint", () => {
    const src = read("src/app/imprimir/_components/TicketView.tsx");
    expect(src).toMatch(/autoPrint/);
    expect(src).toMatch(/useEffect/);
    expect(src).toMatch(/window\.print\(\)/);
  });
});

describe("impresión al cobrar y desde el recibo", () => {
  it("al registrarse el cobro se imprime la comanda de la ronda que mandó (sin esperar)", () => {
    const src = read("src/app/caja/cuenta/[id]/cobrar/_components/CheckoutScreen.tsx");
    expect(src).toContain("usePrint");
    const after = src.slice(src.indexOf("setPaid(res.data)"));
    expect(after).toMatch(/paidComandaUrl\(res\.data\)/);
    expect(src).not.toMatch(/await\s+print\(/);
    // Si la base mandó la ronda a la tablet (tiene fila de cocina) no se imprime sola.
    expect(src).toMatch(/if \(shouldPrintSentRound\(read, sentRound\)\) print\(comanda\)/);
  });
  it("el recibo ofrece reimprimir la comanda solo de rondas con líneas activas", () => {
    const src = read("src/app/caja/venta/[id]/_components/SaleReceipt.tsx");
    expect(src).toContain("reprintRounds(");
    expect(src).toContain("comandaUrl(");
  });
});

describe("reimpresión de comanda", () => {
  it("los botones de reimprimir piden la comanda como reimpresa; Enviar no", () => {
    const account = read("src/app/caja/cuenta/[id]/_components/AccountScreen.tsx");
    expect(account).toMatch(/onReprint=\{\(round\) => print\(comandaUrl\(orderId, round, \{ reprint: true \}\)\)\}/);
    // Enviar imprime la comanda solo si la ronda no llegó a la tablet (ver kitchen-integration).
    expect(account).toMatch(/if \(shouldPrintSentRound\(read, round\)\) print\(comandaUrl\(orderId, round\)\)/);
    const receipt = read("src/app/caja/venta/[id]/_components/SaleReceipt.tsx");
    expect(receipt).toContain("comandaUrl(sale.id, round, { reprint: true })");
  });
  it("la página de la comanda lee ?reimpresa y el armado la recibe", () => {
    expect(read("src/app/imprimir/comanda/[orderId]/[round]/page.tsx")).toContain("reimpresa");
    expect(read("src/lib/print/load.ts")).toMatch(/reprint/);
  });
  it("Reimprimir comanda solo en rondas con líneas activas", () => {
    expect(read("src/app/caja/cuenta/[id]/_components/OrderLines.tsx")).toContain("reprintRounds(order.lines)");
  });
});

describe("vista previa: no imprime ni avisa, mismo acceso", () => {
  const pages = [
    "src/app/imprimir/comanda/[orderId]/[round]/page.tsx",
    "src/app/imprimir/cuenta/[orderId]/page.tsx",
    "src/app/imprimir/recibo/[orderId]/page.tsx",
    "src/app/imprimir/prueba/page.tsx",
  ];
  it("cada ruta lee ?vista con parseVista y lo pasa a TicketPage (que sigue usando loadTicket)", () => {
    for (const p of pages) {
      const src = read(p);
      expect(src).toContain("parseVista");
      expect(src).toContain("vista={vista}");
    }
    expect(read("src/app/imprimir/_components/ticket-page.tsx")).toContain("loadTicket(request)");
  });
  it("con vista, TicketClient apaga autoPrint y no avisa", () => {
    const client = read("src/app/imprimir/_components/TicketClient.tsx");
    expect(client).toContain("const print = autoPrint && !vista");
    expect(client).toMatch(/if \(empty && print\)/);
  });
});
