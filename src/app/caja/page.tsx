import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import BusinessMark from "@/components/BusinessMark";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import CajaMenu from "@/components/shell/CajaMenu";
import { IDLE_LOCK_MS } from "@/config/app";
import { getCurrentBranding } from "@/lib/branding/current";
import { isStaffAccount } from "@/lib/auth/accounts";
import { readDevice } from "@/lib/auth/session";
import { boardErrorKey } from "@/lib/orders/errors";
import { requireOrderCtx } from "@/lib/orders/context";
import { getOpenShift, listOpenOrders, listTables } from "@/lib/orders/service";
import { createServerClient } from "@/lib/supabase/server";
import { lockAction } from "./actions";
import CajaBoard from "./_components/CajaBoard";
import { btn, btnPrimary, errorText } from "./_components/ui";

/**
 * Pantalla de caja: quién atiende, mesas con su estado, cuentas para llevar abiertas y turno.
 * Los datos iniciales se leen aquí (servidor); `CajaBoard` los mantiene al día. El permiso
 * `order.manage` y la sucursal (cookie de la caja vinculada) se exigen en cada lectura/acción.
 */
export default async function CajaPage() {
  const t = await getTranslations("caja");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const device = await readDevice();
  const staff = isStaffAccount(auth.user);

  const { data: memberships } = await supabase
    .from("memberships")
    .select("org_id, display_name")
    .eq("user_id", auth.user.id);
  const me =
    (memberships ?? []).find((m) => m.org_id === device?.orgId) ?? (memberships ?? [])[0] ?? null;

  let branchName: string | null = null;
  if (device) {
    const { data: branch } = await supabase
      .from("branches")
      .select("name")
      .eq("id", device.branchId)
      .eq("org_id", device.orgId)
      .maybeSingle<{ name: string }>();
    branchName = branch?.name ?? null;
  }

  const brand = await getCurrentBranding();
  const ctx = await requireOrderCtx("order.manage");
  let body: React.ReactNode;
  if (!ctx.ok) {
    // Un empleado sin la cookie de la caja recibe `unauthenticated`: para él es lo mismo que
    // no tener caja vinculada ("vincula esta computadora").
    const key = boardErrorKey(ctx.error);
    body = (
      <div className="flex flex-col items-start gap-3">
        <p role="alert" className={errorText}>
          {t(`errors.${key}`)}
        </p>
        {key === "no_device" && !staff && (
          <Link href="/caja/link" className={btnPrimary}>
            {t("board.linkComputer")}
          </Link>
        )}
      </div>
    );
  } else {
    const [tables, orders, shift, canShift, canSales] = await Promise.all([
      listTables(ctx.data),
      listOpenOrders(ctx.data),
      getOpenShift(ctx.data),
      requireOrderCtx("shift.manage"),
      requireOrderCtx("payment.take"),
    ]);
    if (!tables.ok || !orders.ok || !shift.ok) {
      const failed = !tables.ok ? tables : !orders.ok ? orders : shift;
      body = (
        <p role="alert" className={errorText}>
          {t(`errors.${boardErrorKey(failed.ok ? "failed" : failed.error)}`)}
        </p>
      );
    } else {
      body = (
        <CajaBoard
          initial={{ tables: tables.data, orders: orders.data, shift: shift.data }}
          canManageShift={canShift.ok}
          canSeeSales={canSales.ok}
          canLink={!staff}
        />
      );
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-5 p-4">
      <DeviceIdleLock />
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-2">
          {brand && <BusinessMark name={brand.displayName} logoUrl={brand.logoUrl} />}
          <h1 className="text-3xl font-semibold">{t("title")}</h1>
          {me && <p className="break-words">{t("signedInAs", { name: me.display_name })}</p>}
          {branchName && <p className="break-words">{t("branch", { name: branchName })}</p>}
        </div>
        <div className="flex items-center gap-2">
          <CajaMenu />
          <form action={lockAction}>
            <button type="submit" className={btn}>
              {t("switchUser")}
            </button>
          </form>
        </div>
      </header>
      {body}
      {device && (
        <p className="text-sm text-ink-3">
          {t("idleNotice", { minutes: Math.round(IDLE_LOCK_MS / 60_000) })}
        </p>
      )}
    </main>
  );
}
