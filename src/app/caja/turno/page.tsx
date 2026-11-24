import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import CajaMenu from "@/components/shell/CajaMenu";
import { isStaffAccount } from "@/lib/auth/accounts";
import { boardErrorKey } from "@/lib/orders/errors";
import { requireOrderCtx } from "@/lib/orders/context";
import { getClockedMembers, getOpenShift, getShiftSummary, listOpenOrders } from "@/lib/orders/service";
import { getTipConfig, listTipMembers } from "@/lib/orders/tips";
import { createServerClient } from "@/lib/supabase/server";
import { btn, btnPrimary, errorText } from "../_components/ui";
import ShiftPanel from "./_components/ShiftPanel";

/**
 * Turno de caja: datos del turno abierto, movimientos de efectivo y corte. Ver el turno basta con
 * `order.manage`; abrir, registrar movimientos y cerrar exigen `shift.manage` (la base lo exige
 * de nuevo en cada función).
 */
export default async function ShiftPage() {
  const t = await getTranslations("caja");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const staff = isStaffAccount(auth.user);

  const ctx = await requireOrderCtx("order.manage");
  let body: React.ReactNode;
  if (!ctx.ok) {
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
    const [shift, orders, canShift] = await Promise.all([
      getOpenShift(ctx.data),
      listOpenOrders(ctx.data),
      requireOrderCtx("shift.manage"),
    ]);
    if (!shift.ok || !orders.ok) {
      const failed = !shift.ok ? shift : orders;
      body = (
        <p role="alert" className={errorText}>
          {t(`errors.${boardErrorKey(failed.ok ? "failed" : failed.error)}`)}
        </p>
      );
    } else {
      // Pre-corte y configuración de propinas solo para quien puede cerrar el turno; si alguna
      // lectura falla, la pantalla lo avisa (el pre-corte se recarga con su botón). Si falla la
      // configuración o la lista de empleados no se puede saber si hay reparto: se bloquea el cierre.
      const manage = canShift.ok ? canShift.data : null;
      const [summary, tipConfig, tipMembers, clocked] = await Promise.all([
        manage && shift.data ? getShiftSummary(manage, shift.data.id) : null,
        manage ? getTipConfig(manage) : null,
        manage ? listTipMembers(manage) : null,
        // Quién checó en el turno: si falla, la pantalla propone a todos y lo avisa (no bloquea).
        manage && shift.data ? getClockedMembers(manage, shift.data.id) : null,
      ]);
      body = (
        <ShiftPanel
          initial={{ shift: shift.data, openOrders: orders.data.length }}
          initialSummary={summary?.ok ? summary.data : null}
          tipConfig={tipConfig?.ok && tipMembers?.ok ? tipConfig.data : null}
          members={tipConfig?.ok && tipMembers?.ok ? tipMembers.data : []}
          clocked={clocked?.ok ? clocked.data : null}
          canManage={canShift.ok}
        />
      );
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-5 p-4">
      <DeviceIdleLock />
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold">{t("shift.title")}</h1>
        <CajaMenu />
      </div>
      {body}
      <Link href="/caja" className={`${btn} self-start`}>
        {t("shift.back")}
      </Link>
    </main>
  );
}
