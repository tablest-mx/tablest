import { cn } from "./cn";

/**
 * Mosaico de producto: foto (si hay) o inicial en gris; insignia de cantidad; borde de acento si
 * está en el ticket. `disabled` lo bloquea del todo; `busy` lo atenúa con `aria-disabled` pero lo
 * deja enfocable (el foco puede volver a él). `notice` es un aviso en rojo bajo el precio.
 */
export function ProductTile({
  name,
  price,
  photoUrl,
  photoAlt = "",
  quantity,
  selected,
  disabled,
  busy,
  notice,
  onClick,
}: {
  name: string;
  price: string;
  photoUrl?: string | null;
  photoAlt?: string;
  quantity?: number;
  selected?: boolean;
  disabled?: boolean;
  busy?: boolean;
  notice?: string;
  onClick?: () => void;
}) {
  const initial = name.trim().charAt(0).toUpperCase() || "·";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-disabled={busy || undefined}
      className={cn(
        "relative flex min-h-11 w-full min-w-0 flex-col gap-2 rounded-xl border bg-surface-2 p-3 text-left disabled:opacity-50 aria-disabled:opacity-50",
        selected ? "border-accent shadow-[inset_0_0_0_1px_var(--accent)]" : "border-transparent",
      )}
    >
      <span
        aria-hidden={photoUrl ? undefined : true}
        className={cn(
          "grid w-full place-items-center overflow-hidden rounded-lg bg-surface text-3xl font-semibold leading-none",
          photoUrl ? "aspect-[4/3]" : "h-14",
          selected ? "text-accent" : "text-ink-3",
        )}
      >
        {photoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- URL firmada externa del almacenamiento
          <img src={photoUrl} alt={photoAlt} loading="lazy" className="h-full w-full object-cover" />
        ) : (
          initial
        )}
      </span>
      <span className="line-clamp-2 break-words text-sm font-medium leading-tight text-ink">{name}</span>
      <span className="tnum text-sm font-semibold text-ink-2">{price}</span>
      {notice ? <span className="text-xs font-medium text-danger">{notice}</span> : null}
      {quantity ? (
        <span className="tnum absolute right-2 top-2 grid h-6 min-w-6 place-items-center rounded-full bg-accent px-1.5 text-xs font-semibold text-on-accent">
          {quantity}
        </span>
      ) : null}
    </button>
  );
}
