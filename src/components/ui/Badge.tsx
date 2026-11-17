import type { ReactNode } from "react";
import { cn } from "./cn";
import type { Tone } from "./Notice";

const TONES: Record<Tone, string> = {
  info: "bg-surface-2 text-ink-2",
  warn: "bg-due-bg text-warn-ink",
  success: "bg-success-bg text-accent",
  danger: "bg-surface-2 text-danger",
};

export function Badge({ tone = "info", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold", TONES[tone])}>{children}</span>;
}
