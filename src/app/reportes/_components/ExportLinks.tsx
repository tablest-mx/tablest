import { useLocale, useTranslations } from "next-intl";
import { btn } from "@/components/ui/classes";
import { EXPORT_KINDS, exportHref, exportWillTruncate, MAX_EXPORT_ROWS } from "@/lib/reports/export";
import type { PeriodParams } from "@/lib/reports/view";

/**
 * Descargas CSV del periodo vigente: una fila de cinco botones de 44 px (ventas por cuenta, resumen
 * por día, por producto, por forma de pago y reembolsos). Son enlaces normales a la ruta de
 * descarga (`/reportes/export`), con los mismos parámetros de la URL de la pantalla: sin JavaScript.
 */
export default function ExportLinks({
  orgId,
  branchId,
  params,
  ordersCount,
}: {
  orgId: string;
  branchId: string;
  params: PeriodParams;
  /** Cuentas del periodo (del resumen), para avisar si la descarga de cuentas se cortará. */
  ordersCount: number | null;
}) {
  const t = useTranslations("reportes.export");
  const lang = useLocale() === "en" ? "en" : "es";
  const willCut = ordersCount !== null && exportWillTruncate(ordersCount);
  return (
    <section aria-labelledby="rep-export" className="flex min-w-0 flex-col gap-3">
      <h2 id="rep-export" className="text-xl font-semibold">
        {t("title")}
      </h2>
      <p className="text-sm text-ink-2">{t("hint")}</p>
      {willCut && (
        <p role="note" className="text-sm font-semibold text-danger">
          {t("truncated", {
            count: new Intl.NumberFormat(lang === "es" ? "es-MX" : "en-US").format(ordersCount),
            max: new Intl.NumberFormat(lang === "es" ? "es-MX" : "en-US").format(MAX_EXPORT_ROWS),
          })}
        </p>
      )}
      <ul className="flex min-w-0 flex-wrap gap-2">
        {EXPORT_KINDS.map((kind) => (
          <li key={kind} className="min-w-0">
            <a
              href={exportHref(kind, orgId, branchId, params, lang)}
              download
              className={`${btn} max-w-full break-words text-center`}
            >
              {t(kind)}
              <span className="sr-only"> (CSV)</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
