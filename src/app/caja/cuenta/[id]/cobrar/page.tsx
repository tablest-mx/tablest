import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { isStaffAccount } from "@/lib/auth/accounts";
import { isUuid } from "@/lib/catalog/service-core";
import { requireOrderCtx } from "@/lib/orders/context";
import { boardErrorKey } from "@/lib/orders/errors";
import { getOrder } from "@/lib/orders/service";
import { getOrderLoyalty } from "@/lib/customers/service";
import { createServerClient } from "@/lib/supabase/server";
import { btn, btnPrimary, errorText } from "../../../_components/ui";
import CheckoutScreen from "./_components/CheckoutScreen";

/**
 * Pantalla de cobro de una cuenta abierta. La carga inicial se hace aquí (servidor); la pantalla
 * la mantiene al día. El id viene de la URL y solo se usa como filtro: la sucursal sale de la
 * caja vinculada y la cuenta se lee con el RLS de quien cobra. Sin `payment.take` no hay acceso;
 * una cuenta ya cobrada lleva a su venta.
 */
export default async function CheckoutPage({ params }: PageProps<"/caja/cuenta/[id]/cobrar">) {
  const t = await getTranslations("caja");
  const tc = await getTranslations("caja.checkout");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const staff = isStaffAccount(auth.user);
  const { id } = await params;

  const problem = (key: ReturnType<typeof boardErrorKey>) => (
    <div className="flex flex-col items-start gap-3">
      <p role="alert" className={errorText}>
        {tc(`errors.${key}`)}
      </p>
      {key === "no_device" && !staff && (
        <Link href="/caja/link" className={btnPrimary}>
          {t("board.linkComputer")}
        </Link>
      )}
    </div>
  );

  let body: React.ReactNode;
  let screen = false;
  const ctx = await requireOrderCtx("payment.take");
  if (!ctx.ok) {
    body = problem(boardErrorKey(ctx.error));
  } else if (!isUuid(id)) {
    body = problem("not_found");
  } else {
    const order = await getOrder(ctx.data, id);
    if (!order.ok) {
      body = problem(boardErrorKey(order.error));
    } else if (order.data.status === "closed") {
      redirect(`/caja/venta/${encodeURIComponent(order.data.id)}`);
    } else if (order.data.status === "cancelled") {
      body = (
        <p role="alert" className={errorText}>
          {tc("cancelled")}
        </p>
      );
    } else {
      let tableName: string | null = null;
      if (order.data.table_id) {
        const { data: table } = await ctx.data.db
          .from("dining_tables")
          .select("name")
          .eq("org_id", ctx.data.orgId)
          .eq("branch_id", ctx.data.branchId)
          .eq("id", order.data.table_id)
          .maybeSingle<{ name: string }>();
        tableName = table?.name ?? null;
      }
      // Si la lectura falla se supone abierto y la base lo exige de nuevo (`no_open_shift`).
      const { data: shift, error: shiftError } = await ctx.data.db
        .from("shifts")
        .select("status")
        .eq("org_id", ctx.data.orgId)
        .eq("id", order.data.shift_id)
        .maybeSingle<{ status: string }>();
      const shiftOpen = shiftError ? true : shift?.status === "open";
      // Cliente frecuente: solo se muestra; si la lectura falla, el cobro sigue sin resumen.
      const loyalty = await getOrderLoyalty(ctx.data, order.data.id);
      screen = true;
      body = (
        <CheckoutScreen
          initialOrder={order.data}
          tableName={tableName}
          shiftOpen={shiftOpen}
          loyalty={loyalty.ok ? loyalty.data : null}
        />
      );
    }
  }

  return (
    // Desde lg el cobro va en dos columnas (pagos | teclado y Confirmar): necesita más ancho.
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 lg:max-w-6xl">
      <DeviceIdleLock />
      {body}
      {!screen && (
        <Link href={isUuid(id) ? `/caja/cuenta/${encodeURIComponent(id)}` : "/caja"} className={`${btn} self-start`}>
          {tc("back")}
        </Link>
      )}
    </main>
  );
}
