import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { btn, btnPrimary, errorText, field } from "@/components/ui/classes";
import { listCustomers } from "@/lib/customers/admin-service";
import { formatPhone } from "@/lib/customers/admin-view";
import { customerSearchQuery } from "@/lib/customers/search";
import { formatLastSeen } from "@/lib/devices/view";
import ClientesShell from "./_components/ClientesShell";
import CustomersList, { type CustomerListItem } from "./_components/CustomersList";
import { resolveClientesScope } from "./_lib/scope";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Lista de clientes del negocio (dueño o gerente con correo y `customer.manage`). Búsqueda con
 * `?q=` (nombre, o 4+ cifras del teléfono) y paginación con `?page=` de 50 en 50; `?org=` elige
 * entre los negocios propios. La base filtra y vuelve a exigir el permiso.
 */
export default async function CustomersPage({ searchParams }: PageProps<"/clientes">) {
  const t = await getTranslations("clientes");
  const locale = (await getLocale()) === "en" ? "en" : "es";
  const sp = await searchParams;
  const scope = await resolveClientesScope(sp);
  if (!scope.ok) {
    return (
      <ClientesShell title={t("title")}>
        <p role="alert" className={errorText}>
          {t("noAccess")}
        </p>
      </ClientesShell>
    );
  }

  const query = (first(sp.q) ?? "").trim().slice(0, 60);
  const rawPage = Number(first(sp.page) ?? "1");
  const page = Number.isInteger(rawPage) && rawPage >= 1 && rawPage <= 100_000 ? rawPage : 1;
  const res = await listCustomers(scope.ctx, { query: query === "" ? null : customerSearchQuery(query), page });

  const orgQ = `org=${scope.org.id}`;
  const href = (p: number) =>
    `/clientes?${orgQ}${query ? `&q=${encodeURIComponent(query)}` : ""}${p > 1 ? `&page=${p}` : ""}`;
  const now = new Date();

  const search = (
    <form action="/clientes" method="get" role="search" className="flex flex-col gap-2">
      <input type="hidden" name="org" value={scope.org.id} />
      <label htmlFor="cl-q" className="text-sm font-medium">
        {t("searchLabel")}
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id="cl-q"
          name="q"
          type="search"
          defaultValue={query}
          maxLength={60}
          autoComplete="off"
          aria-describedby="cl-q-hint"
          className={`${field} max-w-md flex-1`}
        />
        <button type="submit" className={btnPrimary}>
          {t("searchButton")}
        </button>
        {query && (
          <Link href={`/clientes?${orgQ}`} className={btn}>
            {t("clearSearch")}
          </Link>
        )}
      </div>
      <p id="cl-q-hint" className="text-xs text-ink-3">
        {t("searchHint")}
      </p>
    </form>
  );

  let body: React.ReactNode;
  if (!res.ok) {
    body = (
      <p role="alert" className={errorText}>
        {res.error === "invalid" ? t("errors.invalid") : t("loadFailed")}
      </p>
    );
  } else {
    const { total, rows, pageSize } = res.data;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const items: CustomerListItem[] = rows.map((r) => ({
      id: r.id,
      displayName: r.displayName,
      phoneText: formatPhone(r.phoneE164),
      isStaff: r.isStaff,
      stamps: r.stamps,
      lastVisitText: r.lastVisitAt ? formatLastSeen(r.lastVisitAt, now, locale, scope.timeZone) : t("never"),
      href: `/clientes/${r.id}?${orgQ}`,
    }));
    body = (
      <>
        <p className="text-sm text-ink-2" role="status">
          {t("total", { count: total })}
        </p>
        <CustomersList rows={items} hasQuery={query !== ""} />
        {pages > 1 && (
          <nav aria-label={t("pagination.label")} className="flex flex-wrap items-center gap-3">
            {page > 1 ? (
              <Link href={href(page - 1)} className={btn}>
                {t("pagination.prev")}
              </Link>
            ) : null}
            <span className="text-sm text-ink-2">{t("pagination.page", { page: Math.min(page, pages), pages })}</span>
            {page < pages ? (
              <Link href={href(page + 1)} className={btn}>
                {t("pagination.next")}
              </Link>
            ) : null}
          </nav>
        )}
      </>
    );
  }

  return (
    <ClientesShell title={t("title")} orgs={scope.orgs} orgId={scope.org.id} basePath="/clientes" switchLabel={t("switchBusiness")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-2">{t("intro")}</p>
        <Link href={`/clientes/programa?${orgQ}`} className={btn}>
          {t("programLink")}
        </Link>
      </div>
      {search}
      {body}
    </ClientesShell>
  );
}
