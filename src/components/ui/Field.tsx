import type { ReactNode } from "react";

export const FIELD_CONTROL =
  "min-h-11 w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 text-ink placeholder:text-ink-3";

type FieldProps = {
  id: string;
  label: string;
  error?: string | null;
  hint?: string;
  children: ReactNode;
};

/** Etiqueta + control + ayuda/error. El control debe usar el mismo `id` y `aria-describedby={`${id}-msg`}`. */
export function Field({ id, label, error, hint, children }: FieldProps) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ink-2">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-msg`} role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-msg`} className="text-sm text-ink-3">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
