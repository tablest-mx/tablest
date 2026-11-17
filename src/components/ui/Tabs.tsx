"use client";

import { cn } from "./cn";

/** Chips de categoría: el contenedor se desplaza horizontalmente, la página no. */
export function Tabs<T extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-2 overflow-x-auto pb-1">
      {items.map((i) => (
        <button
          key={i.value}
          type="button"
          role="tab"
          aria-selected={i.value === value}
          onClick={() => onChange(i.value)}
          className={cn(
            "inline-flex min-h-11 shrink-0 items-center rounded-lg border px-4 text-sm font-medium whitespace-nowrap",
            i.value === value
              ? "border-accent bg-surface font-semibold text-accent shadow-[inset_0_0_0_1px_var(--accent)]"
              : "border-line bg-surface-2 text-ink",
          )}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}
