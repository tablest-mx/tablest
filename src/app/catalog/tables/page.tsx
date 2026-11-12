import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { listBranches, listTables } from "@/lib/catalog/service-core";
import OrgHeader from "../_components/OrgHeader";
import TablesManager from "../_components/TablesManager";
import { loadCatalogPage } from "../_lib/page-context";

/**
 * Mesas del local: se administran por sucursal (`?branch=`; la primera por omisión). Incluye las
 * desactivadas (atenuadas): una mesa nunca se borra.
 */
export default async function TablesPage({ searchParams }: PageProps<"/catalog/tables">) {
  const t = await getTranslations("catalog");
  const { orgs, org, ctx } = await loadCatalogPage(searchParams);
  if (!org) return <p>{t("noBusiness")}</p>;
  const header = <OrgHeader orgs={orgs} org={org} path="/catalog/tables" />;
  if (!ctx) {
    return (
      <>
        {header}
        <p role="alert">{t("noAccess")}</p>
      </>
    );
  }

  const branchesRes = await listBranches(ctx);
  if (!branchesRes.ok) {
    return (
      <>
        {header}
        <p role="alert">{t(`errors.${branchesRes.error}`)}</p>
      </>
    );
  }
  const branches = branchesRes.data;
  const wanted = (await searchParams).branch;
  const branch = branches.find((b) => b.id === wanted) ?? branches[0] ?? null;

  const res = branch ? await listTables(ctx, branch.id) : null;
  return (
    <>
      {header}
      <h2 className="text-xl font-semibold">{t("tables.title")}</h2>
      <p className="text-sm opacity-80">{t("tables.hint")}</p>
      {!branch || !res ? (
        <p className="text-sm">{t("tables.noBranches")}</p>
      ) : (
        <>
          {branches.length > 1 && (
            <nav aria-label={t("tables.branchPicker")} className="flex flex-wrap gap-3 text-sm">
              {branches.map((b) => (
                <Link
                  key={b.id}
                  href={`/catalog/tables?org=${org.id}&branch=${b.id}`}
                  className={`inline-block py-2 ${b.id === branch.id ? "font-semibold" : "underline"}`}
                  aria-current={b.id === branch.id ? "true" : undefined}
                >
                  {b.name}
                </Link>
              ))}
            </nav>
          )}
          <p className="text-sm">{t("tables.branch", { name: branch.name })}</p>
          {res.ok ? (
            // `key`: al cambiar de negocio o de sucursal se reinicia el estado de los formularios.
            <TablesManager
              key={`${org.id}:${branch.id}`}
              orgId={org.id}
              branchId={branch.id}
              tables={res.data.map((x) => ({ id: x.id, name: x.name, active: x.active }))}
            />
          ) : (
            <p role="alert">{t(`errors.${res.error}`)}</p>
          )}
        </>
      )}
    </>
  );
}
