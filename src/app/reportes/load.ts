import { fail, type OrderResult } from "@/lib/orders/errors";
import type { Period } from "@/lib/reports/periods";
import {
  getSalesReport,
  type CategoryRow,
  type DailyPoint,
  type MethodRow,
  type ProductRow,
  type ReportsCtx,
  type ShiftCut,
  type StaffRow,
  type SummaryReport,
} from "@/lib/reports/service";

export type ReportsSnapshot = {
  summary: OrderResult<SummaryReport>;
  previous: OrderResult<SummaryReport>;
  daily: OrderResult<DailyPoint[]>;
  methods: OrderResult<MethodRow[]>;
  products: OrderResult<ProductRow[]>;
  categories: OrderResult<CategoryRow[]>;
  staff: OrderResult<StaffRow[]>;
  shifts: OrderResult<ShiftCut[]>;
};

/**
 * Lee todas las secciones del periodo (y el resumen del anterior) con el contexto de reportes; la
 * base exige `reports.view` en cada llamada. Cada sección responde por separado: si una falla, el
 * resto se muestra y esa dice que no cargó.
 */
export async function loadReports(ctx: ReportsCtx, period: Period): Promise<ReportsSnapshot> {
  const range = { from: period.from, to: period.to };
  const safe = <T,>(p: Promise<OrderResult<T>>): Promise<OrderResult<T>> =>
    p.catch((e) => {
      console.error("reportes: lectura falló", e instanceof Error ? e.message : "error");
      return fail("failed");
    });
  const [summary, previous, daily, methods, products, categories, staff, shifts] = await Promise.all([
    safe(getSalesReport(ctx, "summary", range)),
    safe(getSalesReport(ctx, "summary", { from: period.previous.from, to: period.previous.to })),
    safe(getSalesReport(ctx, "daily", range)),
    safe(getSalesReport(ctx, "methods", range)),
    safe(getSalesReport(ctx, "products", range)),
    safe(getSalesReport(ctx, "categories", range)),
    safe(getSalesReport(ctx, "staff", range)),
    safe(getSalesReport(ctx, "shifts", range)),
  ]);
  return { summary, previous, daily, methods, products, categories, staff, shifts };
}
