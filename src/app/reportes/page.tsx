import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { errorText } from "@/components/ui/classes";
import { isStaffAccount } from "@/lib/auth/accounts";
import { readDevice } from "@/lib/auth/session";
import { orderErrorKey, type OrderResult } from "@/lib/orders/errors";
import { requireReportsCtx } from "@/lib/reports/context";
import { isTimeZone, localDate, resolvePeriod, type Period } from "@/lib/reports/periods";
import { isEmptySummary, parsePeriodParams, periodTitle, type PeriodParams } from "@/lib/reports/view";
import { createServerClient } from "@/lib/supabase/server";
import { CategoriesBlock, KindsBlock, MethodsBlock, ProductsBlock, StaffBlock } from "./_components/Breakdown";
import DailyChart from "./_components/DailyChart";
import ExportLinks from "./_components/ExportLinks";
import PeriodBar from "./_components/PeriodBar";
import ShiftCuts from "./_components/ShiftCuts";
import SummaryCards from "./_components/SummaryCards";
import { loadReports } from "./load";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Reportes de ventas. Solo dueño o gerente con sesión de correo (una cuenta de empleado no entra) y
 * con `reports.view`; la base lo exige otra vez en cada lectura. Negocio y sucursal se eligen con
 * `?org=` y `?branch=` solo entre los propios; el periodo, con `?p=week|month|custom&d=YYYY-MM-DD`
 * (rango libre: `&from=&to=`). Los días se cuentan en la zona horaria de la SUCURSAL, no en la del equipo.
 */
export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getTranslations("reportes");
  const locale = (await getLocale()) === "en" ? "en" : "es";
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const sp = await searchParams;

  const shell = (body: React.ReactNode) => (
    <main className="mx-auto flex w-full max-w-5xl min-w-0 flex-1 flex-col gap-5 px-4 py-6">
      <DeviceIdleLock />
      <h1 className="text-3xl font-semibold">{t("title")}</h1>
      {body}
      <Link href="/dashboard" className="inline-flex min-h-11 items-center text-sm underline">
        {t("back")}
      </Link>
    </main>
  );
  const problem = (message: string) =>
    shell(
      <p role="alert" className={errorText}>
        {message}
      </p>,
    );
  const sectionError = <p className={errorText}>{t("sectionFailed")}</p>;

  if (isStaffAccount(auth.user)) return problem(t("noAccess"));

  const { data: managed } = await supabase
    .from("memberships")
    .select("org_id")
    .eq("user_id", auth.user.id)
    .eq("active", true)
    .in("role", ["owner", "manager"]);
  const orgIds = [...new Set((managed ?? []).map((m) => m.org_id as string))];
  if (orgIds.length === 0) return problem(t("noAccess"));
  const { data: orgs } = await supabase.from("orgs").select("id, name").in("id", orgIds).order("name");
  const orgList = (orgs ?? []) as { id: string; name: string }[];
  const org = orgList.find((o) => o.id === first(sp.org)) ?? orgList[0];
  if (!org) return problem(t("noAccess"));

  const { data: branchRows } = await supabase
    .from("branches")
    .select("id, name, timezone")
    .eq("org_id", org.id)
    .order("name");
  const branches = (branchRows ?? []) as { id: string; name: string; timezone: string }[];
  const device = await readDevice();
  const wantedBranch = first(sp.branch);
  const chosen =
    branches.find((b) => b.id === wantedBranch) ??
    (device && device.orgId.toLowerCase() === org.id
      ? branches.find((b) => b.id === device.branchId.toLowerCase())
      : undefined) ??
    (branches.length === 1 ? branches[0] : undefined);

  const pill = (active: boolean) =>
    `inline-flex min-h-11 max-w-full items-center break-words rounded-full border px-4 text-sm font-semibold ${
      active ? "border-accent text-accent" : "border-line text-ink"
    }`;
  const switcher = (
    <>
      {orgList.length > 1 && (
        <nav aria-label={t("switchBusiness")} className="flex flex-wrap gap-2">
          {orgList.map((o) => (
            <Link key={o.id} href={`/reportes?org=${o.id}`} aria-current={o.id === org.id ? "page" : undefined} className={pill(o.id === org.id)}>
              {o.name}
            </Link>
          ))}
        </nav>
      )}
      {branches.length > 1 && (
        <nav aria-label={t("switchBranch")} className="flex flex-wrap gap-2">
          {branches.map((b) => (
            <Link
              key={b.id}
              href={`/reportes?org=${org.id}&branch=${b.id}`}
              aria-current={b.id === chosen?.id ? "page" : undefined}
              className={pill(b.id === chosen?.id)}
            >
              {b.name}
            </Link>
          ))}
        </nav>
      )}
    </>
  );
  if (!chosen) {
    return shell(
      <>
        {switcher}
        <p className="text-base text-ink-2">{t("pickBranch")}</p>
      </>,
    );
  }

  const ctx = await requireReportsCtx(org.id, chosen.id);
  if (!ctx.ok) return problem(t(`errors.${orderErrorKey(ctx.error)}`));

  const tz = chosen.timezone;
  if (!isTimeZone(tz)) return problem(t("errors.failed"));
  // Un solo reloj por petición: "hoy", el tramo comparado y todas las lecturas usan este instante.
  const now = new Date();
  const today = localDate(now, tz);
  const params: PeriodParams = parsePeriodParams(sp, today);
  let period: Period;
  try {
    period = resolvePeriod(params.kind, params.anchor, tz, params.custom);
  } catch {
    return shell(
      <>
        {switcher}
        <p role="alert" className={errorText}>
          {t("errors.invalid")}
        </p>
      </>,
    );
  }

  const data = await loadReports(ctx.data, period, now);
  const ok = <T,>(r: OrderResult<T>): T | null => (r.ok ? r.data : null);
  const summary = ok(data.summary);
  const previous = ok(data.previous);
  const header = (
    <>
      {switcher}
      <p className="text-sm text-ink-2">{t("intro")}</p>
      <PeriodBar orgId={org.id} branchId={chosen.id} params={params} period={period} today={today} timezone={tz} />
    </>
  );
  if (!summary) {
    return shell(
      <>
        {header}
        <p role="alert" className={errorText}>
          {t(`errors.${orderErrorKey(data.summary.ok ? "failed" : data.summary.error)}`)}
        </p>
      </>,
    );
  }

  const daily = ok(data.daily);
  const methods = ok(data.methods);
  const products = ok(data.products);
  const categories = ok(data.categories);
  const staff = ok(data.staff);
  const shifts = ok(data.shifts);
  const empty = isEmptySummary(summary);

  return shell(
    <>
      {header}
      {empty ? (
        <section aria-labelledby="rep-empty" className="flex min-w-0 flex-col gap-2 rounded-xl bg-surface-2 p-4">
          <h2 id="rep-empty" className="text-xl font-semibold">
            {t("empty.title")}
          </h2>
          <p className="text-base text-ink-2">
            {t("empty.body", { range: periodTitle(params.kind, period.fromDate, period.toDate, locale) })}
          </p>
        </section>
      ) : (
        <>
          <SummaryCards summary={summary} previous={previous} kind={params.kind} partial={data.partial} />
          {!previous && sectionError}
          {daily ? <DailyChart rows={daily} /> : sectionError}
          <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
            {methods ? <MethodsBlock rows={methods} /> : sectionError}
            <KindsBlock summary={summary} />
            {products ? <ProductsBlock rows={products} /> : sectionError}
            {categories ? <CategoriesBlock rows={categories} /> : sectionError}
            {staff ? <StaffBlock rows={staff} /> : sectionError}
          </div>
        </>
      )}
      {shifts ? <ShiftCuts shifts={shifts} timezone={tz} /> : sectionError}
      <ExportLinks orgId={org.id} branchId={chosen.id} params={params} />
    </>,
  );
}
