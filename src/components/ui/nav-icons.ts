import type { ComponentType, SVGProps } from "react";
import type { IconName } from "@/lib/nav/menu";
import {
  BasketIcon, BoxIcon, CalendarIcon, CashIcon, ChartIcon, ClockIcon, CoinsIcon, DeviceIcon, HomeIcon, KeyIcon, KitchenIcon, ListIcon,
  PercentIcon, PrinterIcon, ReceiptIcon, SalesIcon, SettingsIcon, ShieldIcon, ShiftIcon, StoreIcon, SummaryIcon, TableIcon,
  TagIcon, UsersIcon,
} from "./icons";

// Aparte de icons.tsx: la página de muestra (/dev/ui) recorre todos los exports de ese módulo como componentes.
/** Ícono de cada entrada del menú (`IconName` de `@/lib/nav/menu`). */
export const NAV_ICONS: Record<IconName, ComponentType<SVGProps<SVGSVGElement>>> = {
  home: HomeIcon,
  cash: CashIcon,
  receipt: ReceiptIcon,
  shift: ShiftIcon,
  chart: ChartIcon,
  box: BoxIcon,
  tag: TagIcon,
  list: ListIcon,
  percent: PercentIcon,
  table: TableIcon,
  users: UsersIcon,
  clock: ClockIcon,
  calendar: CalendarIcon,
  summary: SummaryIcon,
  kitchen: KitchenIcon,
  settings: SettingsIcon,
  store: StoreIcon,
  printer: PrinterIcon,
  device: DeviceIcon,
  coins: CoinsIcon,
  shield: ShieldIcon,
  key: KeyIcon,
  sales: SalesIcon,
  basket: BasketIcon,
};
