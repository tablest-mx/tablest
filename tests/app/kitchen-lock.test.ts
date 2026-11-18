import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Salida del cocinero: /cocina tiene el mismo botón de bloqueo que /caja (`lockAction`, que
 * cierra la sesión y manda a la pantalla de PIN), en español e inglés y de 44 px o más.
 */
const page = readFileSync(join(process.cwd(), "src/app/cocina/page.tsx"), "utf8");
const es = JSON.parse(readFileSync(join(process.cwd(), "src/i18n/messages/es.json"), "utf8"));
const en = JSON.parse(readFileSync(join(process.cwd(), "src/i18n/messages/en.json"), "utf8"));

describe("botón Bloquear en /cocina", () => {
  it("usa la misma acción que la caja dentro de un formulario", () => {
    expect(page).toMatch(/import \{ lockAction \} from "@\/app\/caja\/actions"/);
    expect(page).toMatch(/<form action=\{lockAction\}>/);
  });

  it("el botón usa la clase de 44 px (min-h-11) y su texto está en es y en", () => {
    expect(page).toMatch(/className=\{btn\}[\s\S]*t\("lock"\)/);
    expect(es.cocina.lock).toBe("Bloquear");
    expect(en.cocina.lock).toBe("Lock");
    expect(typeof es.cocina.idleNotice).toBe("string");
    expect(typeof en.cocina.idleNotice).toBe("string");
  });
});
