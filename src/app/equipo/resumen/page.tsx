import { getTranslations } from "next-intl/server";
import { requireClockCtx } from "@/lib/clock/context";
import { todayLocal } from "@/lib/clock/entries-view";
import { attendanceBetween } from "@/lib/clock/service";
import { summaryRange } from "@/lib/clock/summary-view";
import { weekStartOf } from "@/lib/clock/time";
import TeamError from "../_components/TeamError";
import WeekSummary from "./_components/WeekSummary";

/**
 * Resumen semanal de asistencia (horas, retardos, extras y faltas por persona) con exportación a
 * CSV. Leer exige `clock.view`; exportar exige además `clock.export` (las acciones y la base lo
 * exigen otra vez: aquí solo decide si se pintan los botones).
 */
export default async function SummaryPage() {
  const t = await getTranslations("equipo.resumen");
  const ctx = await requireClockCtx("clock.view");
  if (!ctx.ok) return <TeamError error={ctx.error} />;
  const today = todayLocal(new Date(), ctx.data.timezone);
  // Una primera lectura de un día da las reglas (el inicio de semana sale de ellas).
  const first = await attendanceBetween(ctx.data, today, today);
  if (!first.ok) return <TeamError error={first.error} />;
  const weekStart = weekStartOf(today, first.data.settings.week_starts_on);
  const range = summaryRange(weekStart);
  const [res, exp] = await Promise.all([
    attendanceBetween(ctx.data, range.from, range.to),
    ctx.data.db.rpc("has_permission", { p_org: ctx.data.orgId, p_key: "clock.export" }),
  ]);
  if (!res.ok) return <TeamError error={res.error} />;
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-semibold">{t("title")}</h2>
      <p className="text-sm text-ink-2">{t("hint")}</p>
      <WeekSummary initial={res.data} initialWeekStart={weekStart} canExport={exp.data === true} />
    </section>
  );
}
