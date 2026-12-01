import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { btn, errorText } from "@/components/ui/classes";
import { getProgram, loadProgramChoices } from "@/lib/customers/admin-service";
import ClientesShell from "../_components/ClientesShell";
import ProgramForm from "../_components/ProgramForm";
import { resolveClientesScope } from "../_lib/scope";

/**
 * Configuración del programa de sellos (dueño o gerente con correo y `customer.manage`). Sin fila
 * en la base, el programa está apagado con los valores por omisión. Si hubo fallas al sumar o
 * revertir sellos, se ofrece reconciliar.
 */
export default async function ProgramPage({ searchParams }: PageProps<"/clientes/programa">) {
  const t = await getTranslations("clientes");
  const scope = await resolveClientesScope(await searchParams);
  if (!scope.ok) {
    return (
      <ClientesShell title={t("program.title")}>
        <p role="alert" className={errorText}>
          {t("noAccess")}
        </p>
      </ClientesShell>
    );
  }

  const [program, choices] = await Promise.all([getProgram(scope.ctx), loadProgramChoices(scope.ctx)]);
  const shell = (body: React.ReactNode) => (
    <ClientesShell
      title={t("program.title")}
      orgs={scope.orgs}
      orgId={scope.org.id}
      basePath="/clientes/programa"
      switchLabel={t("switchBusiness")}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-2">{t("program.intro")}</p>
        <Link href={`/clientes?org=${scope.org.id}`} className={btn}>
          {t("title")}
        </Link>
      </div>
      {body}
    </ClientesShell>
  );
  if (!program.ok || !choices.ok) {
    return shell(
      <p role="alert" className={errorText}>
        {t("loadFailed")}
      </p>,
    );
  }
  return shell(
    <ProgramForm
      key={scope.org.id}
      orgId={scope.org.id}
      initial={program.data.config}
      failures={program.data.failures}
      choices={choices.data}
    />,
  );
}
