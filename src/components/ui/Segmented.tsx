"use client";

import { cn } from "./cn";
import { rovingKey } from "./roving";

type Option<T extends string> = { value: T; label: string };

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: Option<T>[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-0.5 rounded-lg border border-line bg-surface-2 p-0.5">
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          onKeyDown={(e) => rovingKey(e, i, options.length, (n) => onChange(options[n].value))}
          onClick={() => onChange(o.value)}
          className={cn(
            "min-h-11 min-w-0 flex-1 rounded-lg px-3 text-sm font-medium",
            o.value === value ? "bg-surface font-semibold text-ink shadow-[inset_0_0_0_1px_var(--line)]" : "text-ink-2",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
