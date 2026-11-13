import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { btn } from "../../../_components/ui";

/**
 * PROVISIONAL (Task 10): destino del botón "Cobrar" de la cuenta. La Task 11 reemplaza esta
 * página por la pantalla de cobro real (con su contexto, permisos y borrador).
 */
export default async function CheckoutPage({ params }: PageProps<"/caja/cuenta/[id]/cobrar">) {
  const t = await getTranslations("caja.checkout");
  const { id } = await params;
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-4">
      <h1 className="text-3xl font-semibold">{t("title")}</h1>
      <p>{t("provisional")}</p>
      <Link href={`/caja/cuenta/${encodeURIComponent(id)}`} className={`${btn} self-start`}>
        {t("back")}
      </Link>
    </main>
  );
}
