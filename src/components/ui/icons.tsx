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

// Íconos del menú de navegación (trazo propio, 24x24).
export const HomeIcon = base("M4 11l8-7 8 7M6 10v10h12V10M10 20v-5h4v5");
export const ChevronDownIcon = base("M6 9l6 6 6-6");
export const UserIcon = base("M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4 4-6 8-6s8 2 8 6");
export const LogoutIcon = base("M10 4H5v16h5M15 8l5 4-5 4M20 12H9");
export const ShiftIcon = base("M4 7h16v12H4zM8 7V4h8v3M4 12h16");
export const ChartIcon = base("M4 20V11M10 20V5M16 20v-6M3 20h18");
export const BoxIcon = base("M12 3l8 4v10l-8 4-8-4V7zM4 7l8 4 8-4M12 11v10");
export const TagIcon = base("M3 12V4h8l10 10-8 8zM7.5 8.5h.01");
export const ListIcon = base("M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01");
export const PercentIcon = base("M19 5L5 19M7 9a2 2 0 100-4 2 2 0 000 4zM17 19a2 2 0 100-4 2 2 0 000 4z");
export const CalendarIcon = base("M4 6h16v14H4zM4 10h16M8 3v4M16 3v4");
export const SummaryIcon = base("M5 4h14v16H5zM9 9h6M9 13h6M9 17h3");
export const KitchenIcon = base("M7 3v8M5 3v4a2 2 0 004 0V3M7 11v10M17 3c-2 2-2 6 0 8v10");
export const StoreIcon = base("M4 9l1-5h14l1 5M4 9a2.5 2.5 0 005 0 2.5 2.5 0 006 0 2.5 2.5 0 005 0M5 12v8h14v-8");
export const PrinterIcon = base("M7 9V3h10v6M7 17H5a1 1 0 01-1-1v-6a1 1 0 011-1h14a1 1 0 011 1v6a1 1 0 01-1 1h-2M7 14h10v7H7z");
export const DeviceIcon = base("M7 3h10a1 1 0 011 1v16a1 1 0 01-1 1H7a1 1 0 01-1-1V4a1 1 0 011-1zM11 18h2");
export const CoinsIcon = base("M12 4a7 4 0 100 8 7 4 0 000-8zM5 8v4c0 2.2 3.1 4 7 4s7-1.8 7-4V8M5 12v4c0 2.2 3.1 4 7 4s7-1.8 7-4v-4");
export const ShieldIcon = base("M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4");
export const KeyIcon = base("M15 8a4 4 0 100 .01M11.5 10.5L4 18v3h3l1-1v-2h2l1-1v-2");
export const SalesIcon = base("M3 6h18l-2 9H5zM7 20h.01M17 20h.01M3 6L2 3");
/** Canasta del mandado: el ícono del grupo Inventario (insumos). */
export const BasketIcon = base("M8 10l4-6 4 6M3 10h18l-2 10H5zM9.5 14v3M14.5 14v3");
