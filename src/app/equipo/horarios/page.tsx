import { getTranslations } from "next-intl/server";
import { requireClockCtx } from "@/lib/clock/context";
import { todayLocal } from "@/lib/clock/entries-view";
import { weekLoadRange } from "@/lib/clock/schedule-view";
import { attendanceBetween } from "@/lib/clock/service";
import { weekStartOf } from "@/lib/clock/time";
import TeamError from "../_components/TeamError";
import WeekGrid from "./_components/WeekGrid";

/**
 * Horario semanal y reglas de asistencia de la sucursal. Leer exige `clock.view` (la base lo exige
 * de nuevo en `attendance_between`); editar exige `schedule.manage` (las acciones y la base lo
 * exigen otra vez: aquí solo decide si se pintan los campos editables).
 */
export default async function SchedulesPage() {
  const t = await getTranslations("equipo.horarios");
  const ctx = await requireClockCtx("clock.view");
  if (!ctx.ok) return <TeamError error={ctx.error} />;
  const today = todayLocal(new Date(), ctx.data.timezone);
  // Una primera lectura de un día da las reglas (el inicio de semana sale de ellas); luego se
  // pide la semana anterior y la actual.
  const first = await attendanceBetween(ctx.data, today, today);
  if (!first.ok) return <TeamError error={first.error} />;
  const weekStart = weekStartOf(today, first.data.settings.week_starts_on);
  const [res, manage] = await Promise.all([
    attendanceBetween(ctx.data, weekLoadRange(weekStart).from, weekLoadRange(weekStart).to),
    ctx.data.db.rpc("has_permission", { p_org: ctx.data.orgId, p_key: "schedule.manage" }),
  ]);
  if (!res.ok) return <TeamError error={res.error} />;
  const canEdit = manage.data === true;
  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-xl font-semibold">{t("title")}</h2>
        <p className="text-sm text-ink-2">{t("hint")}</p>
        {!canEdit && (
          <p role="alert" className="text-sm font-medium">
            {t("readOnly")}
          </p>
        )}
      </div>
      <WeekGrid initial={res.data} initialWeekStart={weekStart} canEdit={canEdit} />
    </section>
  );
}
