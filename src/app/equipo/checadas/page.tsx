import { getTranslations } from "next-intl/server";
import { requireClockCtx } from "@/lib/clock/context";
import { todayLocal } from "@/lib/clock/entries-view";
import { attendanceBetween } from "@/lib/clock/service";
import TeamError from "../_components/TeamError";
import EntriesDay from "./_components/EntriesDay";

/**
 * Checadas del día por persona, con corrección autorizada y foto bajo demanda. Exige `clock.view`
 * (las acciones y la base lo exigen de nuevo); borrar una foto exige además `clock.correct`.
 */
export default async function EntriesPage() {
  const t = await getTranslations("equipo.checadas");
  const ctx = await requireClockCtx("clock.view");
  if (!ctx.ok) return <TeamError error={ctx.error} />;
  const today = todayLocal(new Date(), ctx.data.timezone);
  const [res, correct] = await Promise.all([
    attendanceBetween(ctx.data, today, today),
    ctx.data.db.rpc("has_permission", { p_org: ctx.data.orgId, p_key: "clock.correct" }),
  ]);
  if (!res.ok) return <TeamError error={res.error} />;
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-semibold">{t("title")}</h2>
      <p className="text-sm opacity-80">{t("hint")}</p>
      <EntriesDay initial={res.data} initialDate={today} canForgetPhoto={correct.data === true} />
    </section>
  );
}
