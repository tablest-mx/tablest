// Iconos SVG de trazo fino (sin librería externa). Decorativos: aria-hidden.
import type { SVGProps } from "react";

function base(d: string) {
  return function Icon(props: SVGProps<SVGSVGElement>) {
    return (
      <svg viewBox="0 0 24 24" width={22} height={22} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
        <path d={d} />
      </svg>
    );
  };
}

export const PlusIcon = base("M12 5v14M5 12h14");
export const MinusIcon = base("M5 12h14");
export const TrashIcon = base("M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3");
export const CheckIcon = base("M5 12l5 5 9-10");
export const XIcon = base("M6 6l12 12M18 6L6 18");
export const MenuIcon = base("M4 6h16M4 12h16M4 18h16");
export const TableIcon = base("M4 9h16M6 9v10M18 9v10M3 9l1-4h16l1 4");
export const ReceiptIcon = base("M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6");
export const ClockIcon = base("M12 7v5l3 2M12 3a9 9 0 100 18 9 9 0 000-18z");
export const UsersIcon = base("M9 11a3 3 0 100-6 3 3 0 000 6zM3 20c0-3 3-5 6-5s6 2 6 5M16 11a3 3 0 100-6M18 15c2 .5 3 2 3 5");
export const SettingsIcon = base("M12 15a3 3 0 100-6 3 3 0 000 6zM4 12h2M18 12h2M12 4v2M12 18v2M6.3 6.3l1.4 1.4M16.3 16.3l1.4 1.4M6.3 17.7l1.4-1.4M16.3 7.7l1.4-1.4");
export const SunIcon = base("M12 16a4 4 0 100-8 4 4 0 000 8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5");
export const MoonIcon = base("M20 14A8 8 0 0110 4a8 8 0 1010 10z");
/** Formas de pago del cobro: efectivo (billete), terminal (tarjeta) y transferencia (flechas). */
export const CashIcon = base("M5 6h14a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2zM12 9.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z");
export const CardIcon = base("M5 5h14a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2zM3 10h18");
export const TransferIcon = base("M4 8h15l-4-4M20 16H5l4 4");
