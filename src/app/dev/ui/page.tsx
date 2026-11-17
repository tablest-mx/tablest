import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Field, FIELD_CONTROL } from "@/components/ui/Field";
import * as Icons from "@/components/ui/icons";
import { Notice } from "@/components/ui/Notice";
import { ProductTile } from "@/components/ui/ProductTile";
import { TableTile } from "@/components/ui/TableTile";
import ThemeToggle from "@/components/ThemeToggle";
import KeypadDemo from "./KeypadDemo";

// Página de muestra de los componentes base. Solo existe en desarrollo.
export default function UiShowcase() {
  if (process.env.NODE_ENV === "production") notFound();
  const LONG = "Tacos al pastor con piña, cebolla, cilantro y salsa de la casa extra picante (orden de 5)";
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Componentes base</h1>
        <ThemeToggle />
      </div>
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <Button variant="primary">Cobrar</Button>
          <Button variant="secondary">Guardar</Button>
          <Button variant="danger">Anular</Button>
          <Button variant="ghost">Cancelar</Button>
          <Button variant="primary" disabled>Deshabilitado</Button>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" size="lg">Guardar</Button>
          <Button variant="primary" size="lg">Cobrar $999,999.99</Button>
        </div>
      </Card>
      <Card className="flex flex-col gap-3">
        <Field id="demo-name" label="Nombre" hint="Ayuda corta">
          <input id="demo-name" className={FIELD_CONTROL} aria-describedby="demo-name-msg" defaultValue={LONG} />
        </Field>
        <Field id="demo-pin" label="PIN" error="PIN incorrecto. Quedan 2 intentos.">
          <input id="demo-pin" className={FIELD_CONTROL} aria-describedby="demo-pin-msg" />
        </Field>
      </Card>
      <div className="flex flex-col gap-2">
        <Notice tone="info">Información</Notice>
        <Notice tone="warn">Por cobrar</Notice>
        <Notice tone="success">Enviado a cocina</Notice>
        <Notice tone="danger">No se pudo guardar</Notice>
        <div className="flex gap-2"><Badge>Libre</Badge><Badge tone="warn">Retardo 12 min</Badge><Badge tone="success">Presente</Badge><Badge tone="danger">Falta</Badge></div>
      </div>
      <Card className="flex flex-wrap gap-3 text-ink-2">
        {Object.entries(Icons).map(([name, Icon]) => (
          <span key={name} title={name}><Icon /></span>
        ))}
      </Card>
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
