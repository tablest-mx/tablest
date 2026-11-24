import { loadActiveShell } from "@/lib/nav/load-shell";
import CajaMenuButton from "./CajaMenuButton";

/** Botón de menú para las pantallas de caja: lee el menú del puesto una vez por petición (negocio de la caja). */
export default async function CajaMenu() {
  const { nav } = await loadActiveShell();
  return <CajaMenuButton nav={nav} />;
}
