"use client";

import { pressKey } from "@/lib/design/keypad";
import { cn } from "./cn";

export type KeypadLabels = { back: string; clear: string; key: (k: string) => string };

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "back"];

/** Teclado numérico táctil (teclas de 56 px). `value` es el importe en texto. */
export function Keypad({
  value,
  onChange,
  maxLen,
  labels,
  decimal = true,
  quick,
  onQuick,
  formatQuick,
}: {
  value: string;
  onChange: (v: string) => void;
  maxLen: number;
  labels: KeypadLabels;
  decimal?: boolean;
  quick?: number[];
  onQuick?: (n: number) => void;
  formatQuick?: (n: number) => string;
}) {
  return (
    <div className="flex flex-col gap-3">
      {quick && quick.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {quick.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => onQuick?.(q)}
              className="tnum min-h-11 rounded-lg border border-line bg-surface px-3 text-sm font-semibold text-ink"
            >
              {formatQuick ? formatQuick(q) : q}
            </button>
          ))}
        </div>
      )}
      <div className="grid grid-cols-3 gap-2">
        {KEYS.map((k) => {
          const isBack = k === "back";
          const isDot = k === ".";
          return (
            <button
              key={k}
              type="button"
              disabled={isDot && !decimal}
              aria-label={isBack ? labels.back : labels.key(k)}
              onClick={() => onChange(pressKey(value, k, maxLen))}
              className={cn(
                "tnum min-h-14 rounded-lg text-xl font-semibold disabled:opacity-30",
                isBack ? "border border-transparent bg-transparent text-ink-2" : "border border-line bg-surface text-ink",
              )}
            >
              {isBack ? "⌫" : k}
            </button>
          );
        })}
      </div>
      <button type="button" onClick={() => onChange("")} className="min-h-11 rounded-lg text-sm font-medium text-ink-2">
        {labels.clear}
      </button>
    </div>
  );
}
