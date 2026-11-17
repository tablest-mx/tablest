import { getTranslations } from "next-intl/server";
import { requireClockCtx } from "@/lib/clock/context";
import { listLinkableMembers, listStaff } from "@/lib/clock/service";
import TeamError from "../_components/TeamError";
import StaffManager from "./_components/StaffManager";

/** Personas que checan: alta con PIN, edición, baja lógica y cambio de PIN. Exige `staff.manage`. */
export default async function StaffTeamPage() {
  const t = await getTranslations("equipo.staff");
  const ctx = await requireClockCtx("staff.manage");
  if (!ctx.ok) return <TeamError error={ctx.error} />;
  const [staff, members] = await Promise.all([listStaff(ctx.data), listLinkableMembers(ctx.data)]);
  if (!staff.ok) return <TeamError error={staff.error} />;
  if (!members.ok) return <TeamError error={members.error} />;
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-semibold">{t("title")}</h2>
      <p className="text-sm text-ink-2">{t("hint")}</p>
      <StaffManager initialStaff={staff.data} initialMembers={members.data} />
    </section>
  );
}
