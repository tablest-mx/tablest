import { describe, expect, it } from "vitest";
import { parsePesosToCents } from "@/lib/catalog/money";
import { nextText, parseAmountText } from "@/lib/design/keypad";
import {
  availableFields,
  clampRow,
  defaultField,
  fieldAfterChange,
  keypadQuick,
  resolveField,
  rowAfterRemove,
} from "@/lib/orders/checkout-keypad";
import { newDraft, prepareSend, removePayment, setMode, updatePayment } from "@/lib/orders/checkout-state";

const ORDER = "11111111-1111-4111-8111-111111111111";
const REQ = "22222222-2222-4222-8222-222222222222";
const single = { amountEditable: false, isCash: true };
const singleCard = { amountEditable: false, isCash: false };
const amounts = { amountEditable: true, isCash: true };
const amountsCard = { amountEditable: true, isCash: false };

/** Lo que hace `MoneyInput` con cada tecla: `nextText` y, si es importe, `parseAmountText` al borrador. */
function typeKeys(start: string, keys: string[]): { text: string; cents: number | null } {
  let text = start;
  let replace = true;
  for (const k of keys) {
    text = nextText(text, replace, k, 9);
    replace = false;
  }
  return { text, cents: parseAmountText(text, parsePesosToCents) };
}

describe("campos del teclado del cobro", () => {
  it("cada fila muestra solo sus campos, en orden", () => {
    expect(availableFields(single)).toEqual(["tip", "received"]);
    expect(availableFields(singleCard)).toEqual(["tip"]);
    expect(availableFields(amounts)).toEqual(["amount", "tip", "received"]);
    expect(availableFields(amountsCard)).toEqual(["amount", "tip"]);
  });

  it("por defecto: Importe en 'Por montos', si no Recibido en efectivo, si no Propina", () => {
    expect(defaultField(amounts)).toBe("amount");
    expect(defaultField(amountsCard)).toBe("amount");
    expect(defaultField(single)).toBe("received");
    expect(defaultField(singleCard)).toBe("tip");
  });

  it("el campo elegido manda mientras la fila lo muestre", () => {
    expect(resolveField("tip", amounts)).toBe("tip");
    expect(resolveField("received", amounts)).toBe("received");
    expect(resolveField(null, single)).toBe("received");
    // Importe no existe fuera de "Por montos"; Recibido no existe en Terminal.
    expect(resolveField("amount", single)).toBe("received");
    expect(resolveField("received", singleCard)).toBe("tip");
    expect(resolveField("received", amountsCard)).toBe("amount");
  });

  it("tras cambiar de modo se olvida la elección (manda el de por defecto)", () => {
    expect(fieldAfterChange("received", single, amounts)).toBeNull();
    expect(resolveField(fieldAfterChange("received", single, amounts), amounts)).toBe("amount");
    expect(resolveField(fieldAfterChange("amount", amounts, single), single)).toBe("received");
    expect(resolveField(fieldAfterChange("tip", amountsCard, singleCard), singleCard)).toBe("tip");
  });

  it("al pasar a Terminal se olvida Recibido; si el campo sigue, se conserva", () => {
    expect(fieldAfterChange("received", amounts, amountsCard)).toBeNull();
    expect(fieldAfterChange("tip", amounts, amountsCard)).toBe("tip");
    expect(fieldAfterChange("tip", single, single)).toBe("tip");
    expect(fieldAfterChange(null, single, amounts)).toBeNull();
    // De vuelta a efectivo (la elección ya se olvidó) manda el de por defecto.
    expect(resolveField(null, single)).toBe("received");
    expect(resolveField(null, amounts)).toBe("amount");
  });

  it("los billetes rápidos solo aparecen para Recibido (sin el exacto)", () => {
    expect(keypadQuick("received", 8700)).toEqual([100, 200, 500]);
    expect(keypadQuick("amount", 8700)).toEqual([]);
    expect(keypadQuick("tip", 8700)).toEqual([]);
    expect(keypadQuick("received", 0)).toEqual([]);
  });
});

describe("fila activa", () => {
  it("se ajusta al número de pagos", () => {
    expect(clampRow(0, 1)).toBe(0);
    expect(clampRow(4, 3)).toBe(2);
    expect(clampRow(-1, 3)).toBe(0);
    expect(clampRow(0, 0)).toBe(-1);
  });

  it("al quitar un pago anterior sigue en el mismo pago", () => {
    expect(rowAfterRemove(2, 0, 3)).toBe(1);
    expect(rowAfterRemove(1, 0, 2)).toBe(0);
  });

  it("al quitar uno posterior no cambia", () => expect(rowAfterRemove(0, 2, 3)).toBe(0));

  it("al quitar la activa pasa a la que ocupa su lugar, o a la última", () => {
    expect(rowAfterRemove(1, 1, 3)).toBe(1);
    expect(rowAfterRemove(2, 2, 3)).toBe(1);
  });

  it("un índice fuera de rango o la única fila no se quitan (igual que removePayment)", () => {
    expect(rowAfterRemove(0, 0, 1)).toBe(0);
    expect(rowAfterRemove(1, 5, 3)).toBe(1);
  });

  it("coincide con removePayment: la fila activa apunta al mismo pago", () => {
    let d = setMode(newDraft(ORDER, 1, 30000, REQ), "amounts", 30000);
    d = updatePayment(d, 0, { amountCents: 10000 });
    d = { ...d, payments: [...d.payments, { ...d.payments[0], amountCents: 5000 }, { ...d.payments[0], amountCents: 15000 }] };
    const target = d.payments[2];
    const after = removePayment(d, 0);
    expect(after.payments[rowAfterRemove(2, 0, d.payments.length)]).toBe(target);
  });
});

describe("valor del teclado → borrador (mismo que con teclado físico)", () => {
  it("Importe tecleado en pantalla llega tal cual al borrador y al envío", () => {
    let d = setMode(newDraft(ORDER, 1, 25000, REQ), "amounts", 25000);
    const typed = typeKeys("250.00", ["1", "2", "0", ".", "5"]);
    expect(typed).toEqual({ text: "120.5", cents: 12050 });
    d = updatePayment(d, 0, { amountCents: typed.cents! });
    expect(d.payments[0].amountCents).toBe(12050);
    expect(prepareSend(d, () => REQ).payments[0].amountCents).toBe(12050);
  });

  it("Propina: la primera tecla reemplaza el valor puesto y '12.' vale 12", () => {
    let d = newDraft(ORDER, 1, 10000, REQ);
    const typed = typeKeys("10.00", ["1", "2", "."]);
    expect(typed).toEqual({ text: "12.", cents: 1200 });
    d = updatePayment(d, 0, { tipCents: typed.cents! });
    expect(d.payments[0].tipCents).toBe(1200);
    expect(prepareSend(d, () => REQ).payments[0].tipCents).toBe(1200);
  });

  it("Recibido: el texto tecleado es lo que se envía", () => {
    let d = newDraft(ORDER, 1, 8750, REQ);
    const typed = typeKeys("87.50", ["1", "0", "0"]);
    d = updatePayment(d, 0, { receivedCents: typed.cents! });
    expect(prepareSend(d, () => REQ).payments[0].receivedCents).toBe(10000);
  });

  it("un texto inválido no produce valor (no entra al borrador)", () => {
    expect(parseAmountText("1.2.3", parsePesosToCents)).toBeNull();
    // El teclado propio no puede producir dos puntos ni tres decimales.
    expect(typeKeys("", ["1", ".", "2", ".", "3", "4", "5"])).toEqual({ text: "1.23", cents: 123 });
  });
});
