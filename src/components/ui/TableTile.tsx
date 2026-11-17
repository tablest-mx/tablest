import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "./cn";

export type TableState = "free" | "occupied" | "due";

const STATES: Record<TableState, string> = {
  free: "bg-surface-2 text-ink",
  occupied: "bg-occupied-bg text-ink",
  due: "bg-due-bg text-ink border-warn",
};

/**
 * Mosaico de mesa. El estado se comunica también con texto (`stateLabel`), no solo con color.
 * Con `href` es un enlace (mesa con cuenta abierta); sin él, un botón (`onClick`). `busy` marca
 * `aria-busy` y `disabled` lo bloquea. `ariaLabel` reemplaza el nombre accesible compuesto.
 */
export function TableTile({
  name,
  state,
  stateLabel,
  total,
  href,
  ariaLabel,
  disabled,
  busy,
  onClick,
}: {
  name: ReactNode;
  state: TableState;
  stateLabel: string;
  total?: string;
  href?: string;
  ariaLabel?: string;
  disabled?: boolean;
  busy?: boolean;
  onClick?: () => void;
}) {
  const className = cn(
    "flex min-h-24 w-full min-w-0 flex-col items-start justify-between gap-1 rounded-xl border border-line p-3 text-left disabled:opacity-60",
    STATES[state],
  );
  const body = (
    <>
      <span className="w-full break-words text-base font-semibold leading-tight">{name}</span>
      <span className="text-xs font-medium text-ink-2">{stateLabel}</span>
      {total ? <span className="tnum text-lg font-semibold">{total}</span> : null}
    </>
  );
  if (href) {
    return (
      <Link href={href} aria-label={ariaLabel} className={className}>
        {body}
      </Link>
    );
  }
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      aria-busy={busy}
      onClick={onClick}
      className={className}
    >
      {body}
    </button>
  );
}
