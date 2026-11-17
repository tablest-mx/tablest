"use client";

import type { KeyboardEvent, ReactNode } from "react";
import { useDialogFocus } from "@/components/useDialogFocus";

/** Diálogo modal: hoja inferior en pantallas chicas, centrado en grandes. Se monta solo cuando `open`. */
export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  if (!open) return null;
  return <ModalBody onClose={onClose} title={title}>{children}</ModalBody>;
}

const FOCUSABLE = "a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex=\"-1\"])";

/** Mantiene el foco dentro del diálogo: Tab desde el último vuelve al primero y Mayús+Tab al revés. */
function trapTab(e: KeyboardEvent<HTMLElement>, root: HTMLElement | null): void {
  if (!root) return;
  const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
  if (items.length === 0) return;
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || active === root)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

function ModalBody({ onClose, title, children }: { onClose: () => void; title: string; children: ReactNode }) {
  const ref = useDialogFocus<HTMLDivElement>();
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          else if (e.key === "Tab") trapTab(e, ref.current);
        }}
        className="flex max-h-[95dvh] w-full max-w-md flex-col gap-4 overflow-y-auto rounded-t-xl bg-surface p-4 text-ink outline-none sm:rounded-xl"
      >
        <h2 className="text-lg font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}
