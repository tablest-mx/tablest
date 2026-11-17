import type { ReactNode } from "react";

/**
 * Estructura de pantalla: barra superior (título + acciones) y contenido.
 * `nav` (opcional) se muestra como columna lateral desde 1024 px y como franja desplazable bajo la barra en pantallas chicas.
 */
export function PageShell({
  title,
  actions,
  nav,
  children,
}: {
  title: string;
  actions?: ReactNode;
  nav?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh min-w-0 flex-col bg-surface text-ink">
      <header className="flex min-h-14 items-center gap-3 border-b border-line bg-surface px-4">
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">{title}</h1>
        {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
      </header>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
        {nav ? (
          <nav className="flex gap-2 overflow-x-auto border-b border-line p-2 lg:w-56 lg:flex-none lg:flex-col lg:overflow-visible lg:border-b-0 lg:border-r lg:p-3">
            {nav}
          </nav>
        ) : null}
        <main className="mx-auto w-full min-w-0 max-w-6xl flex-1 p-4">{children}</main>
      </div>
    </div>
  );
}
