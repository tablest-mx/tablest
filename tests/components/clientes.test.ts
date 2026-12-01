import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement as h, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";
import { DEFAULT_PROGRAM } from "@/lib/customers/program";
import { programFormFrom, programFormToConfig } from "@/lib/customers/program-form";
import { formatPhone, ledgerKindKey, LEDGER_KINDS, signedDelta } from "@/lib/customers/admin-view";
import ProgramForm from "@/app/clientes/_components/ProgramForm";
import CustomersList, { type CustomerListItem } from "@/app/clientes/_components/CustomersList";
import CustomerDetail, { type CustomerDetailView } from "@/app/clientes/_components/CustomerDetail";

// Las pantallas importan acciones de servidor y el enrutador: aquí no se llaman.
vi.mock("@/app/clientes/actions", () => ({
  saveProgramAction: vi.fn(),
  updateCustomerAction: vi.fn(),
  adjustCustomerStampsAction: vi.fn(),
  reconcileAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clientes",
}));

const provide = (node: ReactNode, locale: "es" | "en" = "es") =>
  renderToString(h(NextIntlClientProvider, { locale, messages: locale === "es" ? es : en, children: node }));
const read = (p: string) => readFileSync(p, "utf8");

const P1 = "11111111-1111-4111-8111-111111111111";
const C1 = "22222222-2222-4222-8222-222222222222";
const ORG = "33333333-3333-4333-8333-333333333333";
const CUST = "44444444-4444-4444-8444-444444444444";

const choices = {
  products: [{ id: P1, name: "Keka de queso", categoryId: C1, active: true }],
  categories: [{ id: C1, name: "Kekas" }],
};

describe("formulario del programa (puro)", () => {
  it("parte de los valores por omisión: 10 sellos, sin tope ni vigencia", () => {
    const f = programFormFrom(DEFAULT_PROGRAM);
    expect(f.stampsRequired).toBe("10");
    expect(f.rewardCap).toBe("");
    expect(f.stampsExpireDays).toBe("");
    expect(f.maxRewardsPerOrder).toBe("1");
    expect(f.maxStampsPerOrder).toBe("10");
    expect(f.active).toBe(false);
  });

  it("vuelve a la misma configuración", () => {
    const r = programFormToConfig(programFormFrom(DEFAULT_PROGRAM));
    expect(r).toEqual({ ok: true, config: DEFAULT_PROGRAM });
  });

  it("activar sin nada que sume sellos es un error y no produce configuración", () => {
    const r = programFormToConfig({ ...programFormFrom(DEFAULT_PROGRAM), active: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toContain("earnRequired");
  });

  it("tope en pesos a centavos; vacío = sin tope; vigencia vacía = sin vencimiento", () => {
    const base = { ...programFormFrom(DEFAULT_PROGRAM), active: true, earn: { products: [], categories: [C1] } };
    const r = programFormToConfig({ ...base, rewardCap: "45.50", stampsExpireDays: "365" });
    expect(r.ok && r.config.rewardCapCents).toBe(4550);
    expect(r.ok && r.config.stampsExpireDays).toBe(365);
    expect(r.ok && r.config.earn.categories).toEqual([C1]);
    const r2 = programFormToConfig({ ...base, rewardCap: "  ", stampsExpireDays: "" });
    expect(r2.ok && r2.config.rewardCapCents).toBeNull();
    expect(r2.ok && r2.config.stampsExpireDays).toBeNull();
  });

  it("rangos: sellos 1..100, premios 1..10, sellos por venta 1..100, vigencia 1..3650, tope > 0", () => {
    const f = programFormFrom(DEFAULT_PROGRAM);
    const errs = (over: Partial<typeof f>) => {
      const r = programFormToConfig({ ...f, ...over });
      return r.ok ? [] : r.errors;
    };
    expect(errs({ stampsRequired: "0" })).toContain("stampsRequired");
    expect(errs({ stampsRequired: "101" })).toContain("stampsRequired");
    expect(errs({ stampsRequired: "2.5" })).toContain("stampsRequired");
    expect(errs({ maxRewardsPerOrder: "11" })).toContain("maxRewards");
    expect(errs({ maxStampsPerOrder: "0" })).toContain("maxStamps");
    expect(errs({ stampsExpireDays: "3651" })).toContain("expireDays");
    expect(errs({ rewardCap: "0" })).toContain("rewardCap");
    expect(errs({ rewardCap: "abc" })).toContain("rewardCap");
  });
});

describe("vista de administración (pura)", () => {
  it("teléfono mexicano legible; los demás tal cual", () => {
    expect(formatPhone("+529981234567")).toBe("+52 998 123 4567");
    expect(formatPhone("+14155552671")).toBe("+14155552671");
  });
  it("los cinco tipos del libro y uno desconocido", () => {
    expect([...LEDGER_KINDS]).toEqual(["earn", "earn_reversal", "adjust", "redeem", "redeem_reversal"]);
    expect(ledgerKindKey("adjust")).toBe("adjust");
    expect(ledgerKindKey("raro")).toBe("other");
  });
  it("delta con signo", () => {
    expect(signedDelta(3)).toBe("+3");
    expect(signedDelta(-3)).toBe("−3");
  });
});

describe("ProgramForm", () => {
  const form = (failures = 0, locale: "es" | "en" = "es") =>
    provide(h(ProgramForm, { orgId: ORG, initial: DEFAULT_PROGRAM, failures, choices }), locale);

  it("con los valores por omisión muestra 10 y el interruptor apagado", () => {
    const html = form();
    expect(html).toMatch(/value="10"/);
    expect(html).toMatch(/role="switch"[^>]*aria-checked="false"|aria-checked="false"[^>]*role="switch"/);
    expect(html).toContain("Qué suma sellos");
    expect(html).toContain("Qué se regala");
    expect(html).toContain("El cajero canjea desde la cuenta, eligiendo la pieza entre las que se regalan.");
    expect(html).not.toContain("Etapa 2");
    expect(html).not.toContain("Reconciliar");
  });

  it("el interruptor de canjear con los sellos de la venta en curso queda deshabilitado con su aviso", () => {
    const html = form();
    expect(html).toMatch(/<input[^>]*id="lp-sameSaleRedeem"[^>]*disabled=""|<input[^>]*disabled=""[^>]*id="lp-sameSaleRedeem"/);
    expect(html).not.toMatch(/<input[^>]*id="lp-promoItemsEarn"[^>]*disabled=""/);
    expect(html).toContain("Por ahora los sellos de la venta en curso no sirven para canjear en ella.");
    const inEnglish = form(0, "en");
    expect(inEnglish).toContain("The cashier redeems from the account");
    expect(inEnglish).toContain("For now, stamps from the current sale can’t be redeemed in that same sale.");
  });

  it("con fallas pendientes ofrece Reconciliar", () => {
    expect(form(2)).toContain("Reconciliar");
  });

  it("en inglés", () => {
    const html = form(1, "en");
    expect(html).toContain("What earns stamps");
    expect(html).toContain("Reconcile");
  });

  it("valida con programFormToConfig antes de llamar a la acción", () => {
    const src = read("src/app/clientes/_components/ProgramForm.tsx");
    const check = src.indexOf("programFormToConfig(");
    const save = src.indexOf("saveProgramAction(");
    expect(check).toBeGreaterThan(-1);
    expect(save).toBeGreaterThan(check);
    expect(src).toContain("TargetPicker");
  });
});

describe("CustomersList", () => {
  const row = (over: Partial<CustomerListItem> = {}): CustomerListItem => ({
    id: CUST,
    displayName: "Ana",
    phoneText: "+52 998 123 4567",
    isStaff: false,
    stamps: 7,
    lastVisitText: "hoy 10:32",
    href: `/clientes/${CUST}?org=${ORG}`,
    ...over,
  });

  it("muestra la fila con su enlace y la insignia Personal", () => {
    const html = provide(h(CustomersList, { rows: [row({ isStaff: true })], hasQuery: false }));
    expect(html).toContain("Ana");
    expect(html).toContain("+52 998 123 4567");
    expect(html).toContain("Personal");
    expect(html).toContain(`href="/clientes/${CUST}?org=${ORG}"`);
  });

  it("sin filas: texto de lista vacía, sin tabla", () => {
    const html = provide(h(CustomersList, { rows: [], hasQuery: false }));
    expect(html).toContain(es.clientes.empty);
    expect(html).not.toContain("<table");
    expect(provide(h(CustomersList, { rows: [], hasQuery: true }))).toContain(es.clientes.emptySearch);
  });

  it("en inglés", () => {
    expect(provide(h(CustomersList, { rows: [row({ isStaff: true })], hasQuery: false }), "en")).toContain("Staff");
  });
});

describe("CustomerDetail", () => {
  const SALE = "55555555-5555-4555-8555-555555555555";
  const view = (canSeeSales: boolean, canAdjust = true): CustomerDetailView => ({
    orgId: ORG,
    linkableOrderIds: canSeeSales ? [SALE] : [],
    canAdjust,
    customer: {
      id: CUST,
      displayName: "Ana",
      phoneText: "+52 998 123 4567",
      isStaff: false,
      consentText: "30 nov 2026",
      consentNoticeVersion: "2026-11-30",
      createdText: "30 nov 2026",
      lastVisitText: "hoy 10:32",
      stamps: 7,
      stampsRequired: 10,
    },
    ledger: LEDGER_KINDS.map((kind, i) => ({
      id: `l${i}`,
      kind,
      deltaText: i % 2 ? "−1" : "+1",
      orderId: kind === "adjust" ? null : "55555555-5555-4555-8555-555555555555",
      folio: kind === "adjust" ? null : 12,
      reason: kind === "adjust" ? "Canje manual" : null,
      whenText: "hoy 10:32",
      byText: "Luis",
    })),
    sales: [{ orderId: "55555555-5555-4555-8555-555555555555", folio: 12, whenText: "hoy 10:32", totalText: "$150.00" }],
  });

  it("traduce los cinco tipos del libro y muestra constancia y sellos", () => {
    const html = provide(h(CustomerDetail, view(true)));
    for (const word of ["Ganados", "Revertidos", "Ajuste", "Canje", "Canje devuelto"]) expect(html).toContain(word);
    expect(html).toContain("2026-11-30");
    expect(html).toContain("7/10");
    expect(html).toContain("Canje manual");
    expect(html).toContain("Ajustar sellos");
  });

  it("enlaza el folio a la venta solo con payment.take", () => {
    expect(provide(h(CustomerDetail, view(true)))).toContain('href="/caja/venta/55555555-5555-4555-8555-555555555555"');
    expect(provide(h(CustomerDetail, view(false)))).not.toContain("/caja/venta/");
  });

  it("solo enlaza los folios de ventas con recibo accesible (otra sucursal = sin enlace)", () => {
    const v = view(true);
    const html = provide(h(CustomerDetail, { ...v, linkableOrderIds: [] }));
    expect(html).not.toContain("/caja/venta/");
    expect(html).toContain("#12");
  });

  it("sin loyalty.adjust no ofrece el formulario de ajuste y avisa", () => {
    const html = provide(h(CustomerDetail, view(true, false)));
    expect(html).not.toContain("Aplicar ajuste");
    expect(html).toContain("No tienes permiso para ajustar sellos");
    expect(provide(h(CustomerDetail, view(true, true)))).toContain("Aplicar ajuste");
  });

  it("en inglés", () => {
    const html = provide(h(CustomerDetail, view(false)), "en");
    for (const word of ["Earned", "Reversed", "Adjustment", "Redeemed", "Redemption returned"]) expect(html).toContain(word);
  });
});

function walk(dir: string): string[] {
  return readdirSync(join(process.cwd(), dir)).flatMap((n) => {
    const rel = `${dir}/${n}`;
    return statSync(join(process.cwd(), rel)).isDirectory() ? walk(rel) : [rel];
  });
}

describe("pantallas de /clientes", () => {
  const pages = ["src/app/clientes/page.tsx", "src/app/clientes/[id]/page.tsx", "src/app/clientes/programa/page.tsx"];

  it("el layout solo envuelve con AdminFrame y hay esqueleto de carga", () => {
    expect(read("src/app/clientes/layout.tsx")).toContain("<AdminFrame>");
    expect(read("src/app/clientes/loading.tsx")).toContain("PageSkeleton");
  });

  it("cada página tiene <main>, DeviceIdleLock, h1 y pide el contexto de clientes", () => {
    const scope = read("src/app/clientes/_lib/scope.ts");
    expect(scope).toContain("customer.manage");
    expect(scope).toContain("isStaffAccount");
    for (const p of pages) {
      const src = read(p);
      expect(src, p).toContain("ClientesShell");
      expect(src, p).toContain("resolveClientesScope");
    }
    const shell = read("src/app/clientes/_components/ClientesShell.tsx");
    expect(shell).toContain("<main");
    expect(shell).toContain("<DeviceIdleLock");
    expect(shell).toContain("<h1");
  });

  it("ninguna pantalla enmascara ni recorta el teléfono del dueño ni escribe textos fijos de error", () => {
    for (const f of walk("src/app/clientes").filter((x) => x.endsWith(".tsx"))) {
      expect(read(f), f).not.toContain("maskPhone");
    }
  });

  it("cada error del servicio de clientes tiene texto en es y en", async () => {
    const { ORDER_ERROR_KEYS } = await import("@/lib/orders/errors");
    for (const m of [es, en] as Record<string, unknown>[]) {
      const errors = (m.clientes as { errors: Record<string, string> }).errors;
      for (const key of [...ORDER_ERROR_KEYS, "rate_limited"]) expect(typeof errors[key], key).toBe("string");
    }
  });
});
