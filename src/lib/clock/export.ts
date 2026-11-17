import { fail, ok, type OrderResult } from "@/lib/orders/errors";
import type { ClockCtx } from "./context";
import { entriesCsv, entriesFilename, summaryCsv, summaryFilename } from "./csv";
import { attendanceBetween, parseDate, parseRange } from "./service";
import { buildSummary, isAlignedWeek, summaryRange } from "./summary-view";

// Exportación CSV de asistencia (Bloque 4). El permiso `clock.export` lo exige quien llama
// (las acciones piden el contexto con ese permiso) y la lectura vuelve a exigir `clock.view` en
// la base. Los nombres de archivo salen solo de fechas ya validadas.

export type CsvFile = { filename: string; csv: string };

/** CSV del resumen de la semana que empieza en `weekStart` (debe ser el inicio de semana de las reglas). */
export async function exportSummary(
  ctx: ClockCtx,
  weekStart: string,
  labels: Record<string, string>,
  now: Date = new Date(),
): Promise<OrderResult<CsvFile>> {
  const start = parseDate(weekStart);
  if (!start) return fail("invalid");
  const range = summaryRange(start);
  const res = await attendanceBetween(ctx, range.from, range.to);
  if (!res.ok) return res;
  if (!isAlignedWeek(start, res.data.settings)) return fail("invalid");
  const summary = buildSummary(res.data, start, now);
  return ok({
    filename: summaryFilename(start),
    csv: summaryCsv(
      summary.people.map((p) => p.week),
      summary.people.map((p) => p.staff),
      labels,
    ),
  });
}

/** CSV de las checadas con día local entre `from` y `to` (hasta 62 días). */
export async function exportEntries(
  ctx: ClockCtx,
  from: string,
  to: string,
  labels: Record<string, string>,
): Promise<OrderResult<CsvFile>> {
  const range = parseRange(from, to);
  if (!range) return fail("invalid");
  const res = await attendanceBetween(ctx, range.from, range.to);
  if (!res.ok) return res;
  return ok({ filename: entriesFilename(range.from, range.to), csv: entriesCsv(res.data, labels, range) });
}
