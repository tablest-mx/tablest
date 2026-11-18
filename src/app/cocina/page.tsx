import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { lockAction } from "@/app/caja/actions";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { btn, errorText } from "@/components/ui/classes";
import { KITCHEN_IDLE_LOCK_MS } from "@/config/app";
import { isStaffAccount } from "@/lib/auth/accounts";
import { readDevice } from "@/lib/auth/session";
import { staffRoleFor } from "@/lib/auth/route-facts";
import { requireKitchenCtx } from "@/lib/kitchen/context";
import { orderErrorKey } from "@/lib/orders/errors";
import { createServerClient } from "@/lib/supabase/server";
import KitchenBoard from "./_components/KitchenBoard";
import { loadKitchenSnapshot } from "./load";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Pantalla de cocina. Exige `kitchen.manage` (cocina, gerente, dueño): sin él no se lee nada.
 * El cocinero (PIN) entra por la caja vinculada, que fija negocio y sucursal. Dueño o gerente con
 * correo eligen negocio y sucursal (`?org=` y `?branch=`, solo entre los suyos) si la computadora
 * no está vinculada o quieren ver otra. Para el cocinero en su equipo registrado la inactividad es
 * LARGA (10 h): la tablet debe quedar encendida y la pantalla no maneja dinero; sale con "Bloquear".
 */
export default async function KitchenPage({ searchParams }: PageProps<"/cocina">) {
  const t = await getTranslations("cocina");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const staff = isStaffAccount(auth.user);
  const sp = await searchParams;

  const shell = (body: React.ReactNode, keepAwake = false, wide = true) => (
    <main
      className={`mx-auto flex w-full min-w-0 flex-1 flex-col gap-5 px-4 py-6 ${wide ? "max-w-screen-2xl" : "max-w-3xl"}`}
    >
      <DeviceIdleLock keepAwake={keepAwake} />
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold">{t("title")}</h1>
        {/* Salida del empleado con PIN (cocinero): igual que "Cambiar usuario" en la caja, cierra la
            sesión y deja la tablet en la pantalla de PIN. */}
        {staff && (
          <form action={lockAction}>
            <button type="submit" className={btn}>
              {t("lock")}
            </button>
          </form>
        )}
      </header>
      {body}
      {staff && keepAwake && (
        <p className="text-sm text-ink-3">
          {t("idleNotice", { hours: Math.round(KITCHEN_IDLE_LOCK_MS / 3_600_000) })}
        </p>
      )}
      {!staff && (
        <Link href="/dashboard" className="inline-flex min-h-11 items-center text-sm underline">
          {t("back")}
        </Link>
      )}
    </main>
  );
  const problem = (key: string, wide = false) =>
    shell(
      <p role="alert" className={errorText}>
        {t(`errors.${key}`)}
      </p>,
      false,
      wide,
    );

  // Negocio y sucursal que elige quien entra con correo (dueño o gerente).
  let orgId: string | null = null;
  let branchId: string | null = null;
  let switcher: React.ReactNode = null;
  if (!staff) {
    const { data: managed } = await supabase
      .from("memberships")
      .select("org_id")
      .eq("user_id", auth.user.id)
      .eq("active", true)
      .in("role", ["owner", "manager"]);
    const orgIds = [...new Set((managed ?? []).map((m) => m.org_id as string))];
    if (orgIds.length === 0) return problem("forbidden");
    const { data: orgs } = await supabase.from("orgs").select("id, name").in("id", orgIds).order("name");
    const orgList = (orgs ?? []) as { id: string; name: string }[];
    const org = orgList.find((o) => o.id === first(sp.org)) ?? orgList[0];
    if (!org) return problem("forbidden");
    orgId = org.id;

    const { data: branchRows } = await supabase.from("branches").select("id, name").eq("org_id", org.id).order("name");
    const branches = (branchRows ?? []) as { id: string; name: string }[];
    const device = await readDevice();
    const wantedBranch = first(sp.branch);
    const chosen =
      branches.find((b) => b.id === wantedBranch) ??
      (device && device.orgId.toLowerCase() === org.id ? branches.find((b) => b.id === device.branchId.toLowerCase()) : undefined) ??
      (branches.length === 1 ? branches[0] : undefined);
    branchId = chosen?.id ?? null;

    const pill = (active: boolean) =>
      `inline-flex min-h-11 max-w-full items-center break-words rounded-full border px-4 text-sm font-semibold ${
        active ? "border-accent text-accent" : "border-line text-ink"
      }`;
    switcher = (
      <>
        {orgList.length > 1 && (
          <nav aria-label={t("switchBusiness")} className="flex flex-wrap gap-2">
            {orgList.map((o) => (
              <Link key={o.id} href={`/cocina?org=${o.id}`} aria-current={o.id === org.id ? "page" : undefined} className={pill(o.id === org.id)}>
                {o.name}
              </Link>
            ))}
          </nav>
        )}
        {branches.length > 1 && (
          <nav aria-label={t("switchBranch")} className="flex flex-wrap gap-2">
            {branches.map((b) => (
              <Link
                key={b.id}
                href={`/cocina?org=${org.id}&branch=${b.id}`}
                aria-current={b.id === chosen?.id ? "page" : undefined}
                className={pill(b.id === chosen?.id)}
              >
                {b.name}
              </Link>
            ))}
          </nav>
        )}
        {!chosen && <p className="text-base text-ink-2">{t("pickBranch")}</p>}
      </>
    );
    if (!chosen) return shell(switcher);
  }

  const ctx = await requireKitchenCtx(orgId, branchId);
  if (!ctx.ok) return problem(orderErrorKey(ctx.error) === "unauthenticated" ? "no_device" : ctx.error);
  const snapshot = await loadKitchenSnapshot(ctx.data);
  if (!snapshot.ok) return problem(snapshot.error);

  // El bloqueo solo se quita al cocinero (puesto confirmado en la base) en su equipo vinculado.
  const keepAwake = staff && (await staffRoleFor(supabase, auth.user.id, ctx.data.orgId)) === "cook";

  return shell(
    <>
      {switcher}
      <KitchenBoard
        // Al cambiar de negocio o sucursal el tablero empieza de cero.
        key={`${ctx.data.orgId}:${ctx.data.branchId}`}
        orgId={orgId}
        branchId={branchId}
        initial={snapshot.data}
        settingsHref={staff ? null : `/settings/cocina?org=${ctx.data.orgId}`}
      />
    </>,
    keepAwake,
  );
}
