import { notFound } from "next/navigation";
import * as Icons from "@/components/ui/icons";
import { btn, btnOn, btnPrimary, card, errorBox, errorText, field } from "@/components/ui/classes";
import PinDots from "@/components/ui/PinDots";
import { ProductTile } from "@/components/ui/ProductTile";
import { TableTile } from "@/components/ui/TableTile";
import ThemeToggle from "@/components/ThemeToggle";
import KeypadDemo from "./KeypadDemo";

// Página de muestra de los componentes y clases compartidas. Solo existe en desarrollo.
export default function UiShowcase() {
  if (process.env.NODE_ENV === "production") notFound();
  const LONG = "Tacos al pastor con piña, cebolla, cilantro y salsa de la casa extra picante (orden de 5)";
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Componentes base</h1>
        <ThemeToggle />
      </div>
      <section className={`${card} flex flex-col gap-3`}>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnPrimary}>Cobrar</button>
          <button type="button" className={btn}>Guardar</button>
          <button type="button" className={btnOn} aria-pressed>Activo</button>
          <button type="button" className={btn} disabled>Deshabilitado</button>
        </div>
        <input className={field} aria-label="Nombre" defaultValue={LONG} />
        <p className={errorText}>PIN incorrecto. Quedan 2 intentos.</p>
        <p className={errorBox}>No se pudo guardar</p>
        <PinDots filled={2} />
      </section>
      <section className={`${card} flex flex-wrap gap-3 text-ink-2`}>
        {Object.entries(Icons).map(([name, Icon]) => (
          <span key={name} title={name}><Icon /></span>
        ))}
      </section>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <ProductTile name={LONG} price="$185.00" quantity={2} selected />
        <ProductTile name="Agua de jamaica" price="$45.00" />
        <TableTile name="Mesa 4" state="free" stateLabel="Libre" />
        <TableTile name="Terraza 12 — cumpleaños" state="due" stateLabel="Por cobrar" total="$999,999.99" />
      </div>
      <KeypadDemo />
      <p className="tnum text-2xl font-semibold">$999,999.99</p>
    </main>
  );
}
