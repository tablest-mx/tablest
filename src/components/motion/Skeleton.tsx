import type { ReactNode } from "react";
import { cn } from "@/components/ui/cn";

/**
 * Estado de carga anunciado a lectores de pantalla (`role="status"`, `aria-busy`). Los bloques son
 * fijos (sin parpadeo ni pulso): solo aparecen con un fundido corto si la persona no pidió reducir
 * movimiento.
 */
export default function Skeleton({ label, className, children }: { label: string; className?: string; children?: ReactNode }) {
  return (
    <div role="status" aria-busy="true" className={cn("skeleton flex min-w-0 flex-col gap-4", className)}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}

const block = "rounded-xl bg-surface-2";

/**
 * Esqueleto de una pantalla de administración: mismo marco que las páginas (`max-w-5xl`), un título,
 * tarjetas de resumen y renglones de lista. Lo usan los `loading.tsx` de las secciones.
 */
export function PageSkeleton({ label, cards = 4, rows = 4 }: { label: string; cards?: number; rows?: number }) {
  return (
    <main className="mx-auto flex w-full max-w-5xl min-w-0 flex-1 flex-col gap-5 px-4 py-6">
      <Skeleton label={label}>
        <div aria-hidden="true" className={cn(block, "h-9 w-56 max-w-full")} />
        {cards > 0 && (
          <div aria-hidden="true" className="grid min-w-0 grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: cards }, (_, i) => (
              <div key={i} data-skeleton="card" className={cn(block, "h-24")} />
            ))}
          </div>
        )}
        {rows > 0 && (
          <div aria-hidden="true" className="flex min-w-0 flex-col gap-2">
            {Array.from({ length: rows }, (_, i) => (
              <div key={i} data-skeleton="row" className={cn(block, "h-14")} />
            ))}
          </div>
        )}
      </Skeleton>
    </main>
  );
}
