import { getTranslations } from "next-intl/server";
import { requireClockCtx } from "@/lib/clock/context";
import { listPresent } from "@/lib/clock/service";
import TeamError from "../_components/TeamError";
import PresentList from "./_components/PresentList";

/** Quién está dentro ahora. Exige `clock.view`; la base lo exige de nuevo en `list_present`. */
export default async function PresentPage() {
  const t = await getTranslations("equipo.present");
  const ctx = await requireClockCtx("clock.view");
  if (!ctx.ok) return <TeamError error={ctx.error} />;
  const res = await listPresent(ctx.data);
  if (!res.ok) return <TeamError error={res.error} />;
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-semibold">{t("title")}</h2>
      <p className="text-sm text-ink-2">{t("hint")}</p>
      <PresentList initial={res.data} />
    </section>
  );
}
