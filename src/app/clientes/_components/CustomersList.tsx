import { useTranslations } from "next-intl";
import Link from "next/link";
import { badge, card } from "@/components/ui/classes";

export type CustomerListItem = {
  id: string;
  displayName: string | null;
  /** Teléfono completo ya con formato (solo lo ve el dueño o el gerente). */
  phoneText: string;
  isStaff: boolean;
  stamps: number;
  lastVisitText: string;
  href: string;
};

/**
 * Lista de clientes: tabla en escritorio, tarjetas en teléfono. Cada fila lleva a la ficha con un
 * enlace de 44 px. Sin filas, un texto (lista vacía o búsqueda sin resultados), nunca una tabla vacía.
 */
export default function CustomersList({ rows, hasQuery }: { rows: CustomerListItem[]; hasQuery: boolean }) {
  const t = useTranslations("clientes");
  if (rows.length === 0) {
    return <p className={`${card} text-base text-ink-2`}>{hasQuery ? t("emptySearch") : t("empty")}</p>;
  }
  const name = (r: CustomerListItem) => r.displayName ?? t("noName");
  const staff = (r: CustomerListItem) => r.isStaff && <span className={badge}>{t("staff")}</span>;
  return (
    <>
      <ul aria-label={t("listLabel")} className="flex flex-col gap-2 md:hidden">
        {rows.map((r) => (
          <li key={r.id}>
            <Link
              href={r.href}
              aria-label={t("openLabel", { name: name(r) })}
              className="flex min-h-11 flex-col gap-1 rounded-xl border border-line bg-surface p-3"
            >
              <span className="flex flex-wrap items-center gap-2 font-semibold break-words">
                {name(r)} {staff(r)}
              </span>
              <span className="tnum text-sm text-ink-2">{r.phoneText}</span>
              <span className="flex flex-wrap gap-x-4 text-sm text-ink-2">
                <span>
                  {t("col.stamps")}: <span className="tnum font-semibold text-ink">{Math.max(0, r.stamps)}</span>
                </span>
                <span>
                  {t("col.lastVisit")}: {r.lastVisitText}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <div className="hidden min-w-0 overflow-x-auto md:block">
        <table aria-label={t("listLabel")} className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-line text-ink-2">
              <th scope="col" className="py-2 pr-3 font-medium">{t("col.name")}</th>
              <th scope="col" className="py-2 pr-3 font-medium">{t("col.phone")}</th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">{t("col.stamps")}</th>
              <th scope="col" className="py-2 font-medium">{t("col.lastVisit")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-line">
                <td className="py-1 pr-3">
                  <span className="flex flex-wrap items-center gap-2">
                    <Link href={r.href} className="inline-flex min-h-11 items-center font-semibold break-words underline">
                      {name(r)}
                    </Link>
                    {staff(r)}
                  </span>
                </td>
                <td className="tnum py-1 pr-3 whitespace-nowrap">{r.phoneText}</td>
                <td className="tnum py-1 pr-3 text-right font-semibold">{Math.max(0, r.stamps)}</td>
                <td className="py-1">{r.lastVisitText}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
