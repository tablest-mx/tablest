import type { ReactNode } from "react";
import { cn } from "./cn";

export type Tone = "info" | "warn" | "success" | "danger";

const TONES: Record<Tone, string> = {
  info: "bg-surface-2 text-ink",
  warn: "bg-due-bg text-ink",
  success: "bg-success-bg text-ink",
  danger: "bg-surface-2 text-danger border border-danger",
};

export function Notice({ tone = "info", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cn("rounded-lg px-3 py-2 text-sm", TONES[tone], className)}>
      {children}
    </div>
  );
}
