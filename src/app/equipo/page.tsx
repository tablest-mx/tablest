import { redirect } from "next/navigation";
import { teamTabItems } from "@/lib/clock/team-view";
import { loadTeamPermissions } from "./_lib/access";

/** /equipo lleva a la primera pestaña disponible; sin ninguna, el marco ya muestra "sin permiso". */
export default async function TeamIndexPage() {
  const first = teamTabItems(await loadTeamPermissions()).find((i) => i.ready);
  if (first) redirect(first.href);
  return null;
}
