import { loadShell } from "@/lib/nav/load-shell";
import CajaMenuButton from "./CajaMenuButton";

/** Botón de menú para las pantallas de caja: lee el menú del puesto una vez por petición. */
export default async function CajaMenu() {
  const { nav } = await loadShell();
  return <CajaMenuButton nav={nav} />;
}
