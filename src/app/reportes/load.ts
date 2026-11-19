import { fail, type OrderResult } from "@/lib/orders/errors";
import { reportWindow, type Period } from "@/lib/reports/periods";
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
  /** El periodo sigue en curso: la comparación es contra el mismo tramo del anterior. */
  partial: boolean;
};

/**
 * Lee todas las secciones del periodo (y el resumen del anterior) con el contexto de reportes; la
 * base exige `reports.view` en cada llamada. `now` es el reloj de la petición (uno solo para todas
 * las lecturas). Cada sección responde por separado: si una falla, el resto se muestra y esa dice
 * que no cargó.
 */
export async function loadReports(ctx: ReportsCtx, period: Period, now: Date): Promise<ReportsSnapshot> {
  const win = reportWindow(period, now);
  const range = win.current;
  const safe = <T,>(p: Promise<OrderResult<T>>): Promise<OrderResult<T>> =>
    p.catch((e) => {
      console.error("reportes: lectura falló", e instanceof Error ? e.message : "error");
      return fail("failed");
    });
  const [summary, previous, daily, methods, products, categories, staff, shifts] = await Promise.all([
    safe(getSalesReport(ctx, "summary", range)),
    safe(getSalesReport(ctx, "summary", win.previous)),
    safe(getSalesReport(ctx, "daily", range)),
    safe(getSalesReport(ctx, "methods", range)),
    safe(getSalesReport(ctx, "products", range)),
    safe(getSalesReport(ctx, "categories", range)),
    safe(getSalesReport(ctx, "staff", range)),
    safe(getSalesReport(ctx, "shifts", range)),
  ]);
  return { summary, previous, daily, methods, products, categories, staff, shifts, partial: win.partial };
}
