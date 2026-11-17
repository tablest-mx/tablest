import type { ButtonHTMLAttributes } from "react";
import { cn } from "./cn";

export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-accent text-on-accent",
  secondary: "bg-surface-2 text-ink border border-line",
  danger: "bg-surface text-danger border border-danger",
  ghost: "bg-transparent text-ink-2",
};

export function buttonClass(variant: ButtonVariant, size: "md" | "lg" = "md", extra?: string) {
  return cn(
    "inline-flex items-center justify-center gap-2 rounded-lg px-4 font-semibold",
    "disabled:opacity-50 aria-disabled:opacity-50",
    size === "lg" ? "min-h-14 text-base" : "min-h-11 text-sm",
    VARIANTS[variant],
    extra,
  );
}

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: "md" | "lg";
};

export function Button({ variant = "secondary", size = "md", className, type = "button", ...rest }: ButtonProps) {
  return <button type={type} className={buttonClass(variant, size, className)} {...rest} />;
}
