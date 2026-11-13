import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { formatCents } from "@/lib/catalog/money";
import { isUuid } from "@/lib/catalog/service-core";
import { requireOrderCtx } from "@/lib/orders/context";
import { boardErrorKey } from "@/lib/orders/errors";
import { getSale } from "@/lib/orders/service";
import { createServerClient } from "@/lib/supabase/server";
import { btn, card, errorText } from "../../_components/ui";

/**
 * PROVISIONAL (Task 11): destino del cobro. La Task 12 reemplaza esta página por el recibo en
 * pantalla completo (pagos, ajustes, reembolsos). Solo muestra folio y total de una venta cobrada.
 */
export default async function SalePage({ params }: PageProps<"/caja/venta/[id]">) {
  const t = await getTranslations("caja.sale");
  const tc = await getTranslations("caja.checkout");
  const locale = (await getLocale()) === "en" ? "en" : "es";
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const { id } = await params;

  let body: React.ReactNode;
  const ctx = await requireOrderCtx("payment.take");
  if (!ctx.ok) {
    body = (
      <p role="alert" className={errorText}>
        {tc(`errors.${boardErrorKey(ctx.error)}`)}
      </p>
    );
  } else if (!isUuid(id)) {
    body = (
      <p role="alert" className={errorText}>
        {tc("errors.not_found")}
      </p>
    );
  } else {
    const sale = await getSale(ctx.data, id);
    body = sale.ok ? (
      <section className={`${card} flex flex-col gap-2`}>
        <h1 className="text-3xl font-semibold">{t("title")}</h1>
        <p className="text-xl font-medium">{t("folio", { folio: sale.data.folio })}</p>
        <p>{t("total", { amount: formatCents(sale.data.total_cents, locale) })}</p>
        <p className="text-sm opacity-80">{t("provisional")}</p>
      </section>
    ) : (
      <p role="alert" className={errorText}>
        {tc(`errors.${boardErrorKey(sale.error)}`)}
      </p>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-4">
      <DeviceIdleLock />
      {body}
      <Link href="/caja" className={`${btn} self-start`}>
        {t("back")}
      </Link>
    </main>
  );
}
