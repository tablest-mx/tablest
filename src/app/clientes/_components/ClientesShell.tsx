import Link from "next/link";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import type { OrgOption } from "../_lib/scope";

/**
 * Marco de cada pantalla de /clientes: `main` propio, bloqueo por inactividad, título y, si la
 * persona administra varios negocios, el selector `?org=` (solo entre los propios).
 */
export default function ClientesShell({
  title,
  orgs,
  orgId,
  basePath,
  switchLabel,
  children,
}: {
  title: string;
  orgs?: OrgOption[];
  orgId?: string;
  /** Ruta a la que lleva el selector de negocio (la lista o el programa). */
  basePath?: string;
  switchLabel?: string;
  children: React.ReactNode;
}) {
  const pill = (active: boolean) =>
    `inline-flex min-h-11 max-w-full items-center break-words rounded-full border px-4 text-sm font-semibold ${
      active ? "border-accent text-accent" : "border-line text-ink"
    }`;
  return (
    <main className="mx-auto flex w-full max-w-5xl min-w-0 flex-1 flex-col gap-5 px-4 py-6">
      <DeviceIdleLock />
      <h1 className="break-words text-3xl font-semibold">{title}</h1>
      {orgs && orgs.length > 1 && basePath && (
        <nav aria-label={switchLabel} className="flex flex-wrap gap-2">
          {orgs.map((o) => (
            <Link
              key={o.id}
              href={`${basePath}?org=${o.id}`}
              aria-current={o.id === orgId ? "page" : undefined}
              className={pill(o.id === orgId)}
            >
              {o.name}
            </Link>
          ))}
        </nav>
      )}
      {children}
    </main>
  );
}
