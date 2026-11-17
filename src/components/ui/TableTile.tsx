import { cn } from "./cn";

export type TableState = "free" | "occupied" | "due";

const STATES: Record<TableState, string> = {
  free: "bg-surface-2 text-ink",
  occupied: "bg-occupied-bg text-ink",
  due: "bg-due-bg text-ink border-warn",
};

/** Mosaico de mesa. El estado se comunica también con texto (`stateLabel`), no solo con color. */
export function TableTile({
  name,
  state,
  stateLabel,
  total,
  onClick,
}: {
  name: string;
  state: TableState;
  stateLabel: string;
  total?: string;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex min-h-24 w-full min-w-0 flex-col items-start justify-between gap-1 rounded-xl border border-line p-3 text-left",
        STATES[state],
      )}
    >
      <span className="w-full break-words text-base font-semibold leading-tight">{name}</span>
      <span className="text-xs font-medium text-ink-2">{stateLabel}</span>
      {total ? <span className="tnum text-lg font-semibold">{total}</span> : null}
    </button>
  );
}
