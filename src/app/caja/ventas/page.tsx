import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import CajaMenu from "@/components/shell/CajaMenu";
import { isStaffAccount } from "@/lib/auth/accounts";
import { requireOrderCtx } from "@/lib/orders/context";
import { boardErrorKey } from "@/lib/orders/errors";
import { getOpenShift, listShiftSales } from "@/lib/orders/service";
import { createServerClient } from "@/lib/supabase/server";
import { btn, btnPrimary, errorText } from "../_components/ui";
import SalesList from "./_components/SalesList";

/**
 * Ventas cobradas del turno abierto, por folio, y búsqueda por folio en la sucursal. La carga
 * inicial se hace aquí (servidor); `SalesList` la mantiene al día. Exige `payment.take`; la
 * sucursal sale de la caja vinculada.
 */
export default async function SalesPage() {
  const t = await getTranslations("caja.sales");
  const te = await getTranslations("caja.sale.errors");
  const tCaja = await getTranslations("caja");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const staff = isStaffAccount(auth.user);

  const problem = (key: ReturnType<typeof boardErrorKey>) => (
    <div className="flex flex-col items-start gap-3">
      <p role="alert" className={errorText}>
        {te(key)}
      </p>
      {key === "no_device" && !staff && (
        <Link href="/caja/link" className={btnPrimary}>
          {tCaja("board.linkComputer")}
        </Link>
      )}
    </div>
  );

  let body: React.ReactNode;
  const ctx = await requireOrderCtx("payment.take");
  if (!ctx.ok) {
    body = problem(boardErrorKey(ctx.error));
  } else {
    const shift = await getOpenShift(ctx.data);
    if (!shift.ok) {
      body = problem(boardErrorKey(shift.error));
    } else {
      const sales = shift.data ? await listShiftSales(ctx.data, shift.data.id) : null;
      if (sales && !sales.ok) {
        body = problem(boardErrorKey(sales.error));
      } else {
        body = <SalesList shiftId={shift.data?.id ?? null} initialSales={sales?.ok ? sales.data : []} />;
      }
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-4">
      <DeviceIdleLock />
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold">{t("title")}</h1>
        <CajaMenu />
      </div>
      {body}
      <Link href="/caja" className={`${btn} self-start`}>
        {t("back")}
      </Link>
    </main>
  );
}
