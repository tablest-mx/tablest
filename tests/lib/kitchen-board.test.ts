import { describe, expect, it } from "vitest";
import {
  LATE_MINUTES,
  OVERDUE_MINUTES,
  READY_LIMIT,
  cardLabel,
  elapsedMinutes,
  nextAction,
  optionText,
  parseBoard,
  sortCards,
  splitBoard,
  undoAction,
  urgency,
  type KitchenCard,
  type KitchenStatus,
} from "@/lib/kitchen/board";
import { KITCHEN_MODES, parseKitchenMode } from "@/lib/kitchen/config";

const ORDER_A = "11111111-1111-4111-8111-111111111111";
const ORDER_B = "22222222-2222-4222-8222-222222222222";

const card = (over: Partial<KitchenCard> = {}): KitchenCard => ({
  orderId: ORDER_A,
  round: 1,
  label: "Mesa 1",
  sentAt: "2026-11-18T12:00:00.000Z",
  readyAt: null,
  status: "new",
  version: 0,
  lines: [],
  ...over,
});

describe("sortCards: la ronda más antigua primero", () => {
  it("ordena por hora de envío y desempata por cuenta y ronda; no muta la entrada", () => {
    const late = card({ sentAt: "2026-11-18T12:05:00.000Z", orderId: ORDER_A });
    const early = card({ sentAt: "2026-11-18T11:55:00.000Z", orderId: ORDER_B });
    const same2 = card({ sentAt: "2026-11-18T12:00:00.000Z", orderId: ORDER_B, round: 2 });
    const same1 = card({ sentAt: "2026-11-18T12:00:00.000Z", orderId: ORDER_B, round: 1 });
    const sameA = card({ sentAt: "2026-11-18T12:00:00.000Z", orderId: ORDER_A, round: 3 });
    const input = [late, same2, early, same1, sameA];
    expect(sortCards(input)).toEqual([early, sameA, same1, same2, late]);
    expect(input[0]).toBe(late);
  });

  it("compara instantes, no texto (zonas horarias distintas)", () => {
    const utc = card({ sentAt: "2026-11-18T12:00:00.000Z", orderId: ORDER_B });
    const mx = card({ sentAt: "2026-11-18T05:30:00-06:00", orderId: ORDER_A }); // 11:30 Z
    expect(sortCards([utc, mx])).toEqual([mx, utc]);
  });
});

describe("elapsedMinutes y urgency (umbrales 10 y 20 minutos)", () => {
  const sent = "2026-11-18T12:00:00.000Z";
  const at = (min: number, sec = 0) => new Date(Date.parse(sent) + min * 60_000 + sec * 1000);

  it("minutos completos transcurridos; nunca negativo; fecha mala = 0", () => {
    expect(elapsedMinutes(sent, at(0))).toBe(0);
    expect(elapsedMinutes(sent, at(0, 59))).toBe(0);
    expect(elapsedMinutes(sent, at(1))).toBe(1);
    expect(elapsedMinutes(sent, at(9, 59))).toBe(9);
    expect(elapsedMinutes(sent, at(25, 30))).toBe(25);
    expect(elapsedMinutes(sent, at(-3))).toBe(0);
    expect(elapsedMinutes("no es fecha", at(5))).toBe(0);
    expect(elapsedMinutes(sent, at(12).getTime())).toBe(12);
  });

  it("umbrales exactos", () => {
    expect(LATE_MINUTES).toBe(10);
    expect(OVERDUE_MINUTES).toBe(20);
    expect(urgency(0)).toBe("normal");
    expect(urgency(9)).toBe("normal");
    expect(urgency(10)).toBe("late");
    expect(urgency(19)).toBe("late");
    expect(urgency(20)).toBe("overdue");
    expect(urgency(240)).toBe("overdue");
    expect(urgency(Number.NaN)).toBe("normal");
    expect(urgency(-1)).toBe("normal");
    expect(urgency(elapsedMinutes(sent, at(9, 59)))).toBe("normal");
    expect(urgency(elapsedMinutes(sent, at(10)))).toBe("late");
    expect(urgency(elapsedMinutes(sent, at(20)))).toBe("overdue");
  });
});

describe("nextAction y undoAction", () => {
  it("Nueva → Empezar (en preparación) → Lista; lista no avanza", () => {
    expect(nextAction("new")).toEqual({ to: "preparing", labelKey: "start" });
    expect(nextAction("preparing")).toEqual({ to: "ready", labelKey: "ready" });
    expect(nextAction("ready")).toBeNull();
    expect(nextAction("otro" as KitchenStatus)).toBeNull();
  });

  it("deshacer un paso: lista → en preparación → nueva; nueva no se deshace", () => {
    expect(undoAction("ready")).toEqual({ to: "preparing", labelKey: "undo" });
    expect(undoAction("preparing")).toEqual({ to: "new", labelKey: "undo" });
    expect(undoAction("new")).toBeNull();
  });
});

describe("splitBoard: pendientes y entregadas", () => {
  it("pendientes (nuevas y en preparación) de la más antigua a la más reciente; listas de la más reciente", () => {
    const n = card({ orderId: ORDER_A, round: 1, sentAt: "2026-11-18T12:10:00.000Z", status: "new" });
    const p = card({ orderId: ORDER_A, round: 2, sentAt: "2026-11-18T12:00:00.000Z", status: "preparing" });
    const r1 = card({ orderId: ORDER_B, round: 1, status: "ready", readyAt: "2026-11-18T12:20:00.000Z" });
    const r2 = card({ orderId: ORDER_B, round: 2, status: "ready", readyAt: "2026-11-18T12:30:00.000Z" });
    const { open, ready } = splitBoard([r1, n, r2, p]);
    expect(open).toEqual([p, n]);
    expect(ready).toEqual([r2, r1]);
  });

  it("guarda solo las 20 listas más recientes", () => {
    expect(READY_LIMIT).toBe(20);
    const many = Array.from({ length: 30 }, (_, i) =>
      card({
        round: i + 1,
        status: "ready",
        readyAt: new Date(Date.parse("2026-11-18T12:00:00.000Z") + i * 60_000).toISOString(),
      }),
    );
    const { ready, open } = splitBoard(many);
    expect(open).toEqual([]);
    expect(ready).toHaveLength(20);
    expect(ready[0].round).toBe(30);
    expect(ready[19].round).toBe(11);
  });

  it("una lista sin hora de lista va al final de las entregadas", () => {
    const a = card({ round: 1, status: "ready", readyAt: null });
    const b = card({ round: 2, status: "ready", readyAt: "2026-11-18T12:00:00.000Z" });
    expect(splitBoard([a, b]).ready).toEqual([b, a]);
  });
});

describe("cardLabel y optionText", () => {
  const words = { takeout: "Para llevar", tableFallback: "Mesa" };

  it("mesa por su nombre; sin nombre, la palabra de respaldo; para llevar con número y cliente", () => {
    expect(cardLabel({ kind: "dine_in", table_name: "Terraza 2", takeout_number: null, customer_name: null }, words)).toBe(
      "Terraza 2",
    );
    expect(cardLabel({ kind: "dine_in", table_name: null, takeout_number: null, customer_name: null }, words)).toBe("Mesa");
    expect(cardLabel({ kind: "takeout", table_name: null, takeout_number: 3, customer_name: " Rodrigo " }, words)).toBe(
      "Para llevar 3 · Rodrigo",
    );
    expect(
      cardLabel({ kind: "takeout", table_name: null, takeout_number: 4, customer_name: null }, { ...words, takeout: "Takeout" }),
    ).toBe("Takeout 4");
  });

  it("opción con su sección, como en la cuenta", () => {
    expect(optionText({ name: "Rajas", section_name: "Guisado" })).toBe("Guisado: Rajas");
    expect(optionText({ name: "Crema", section_name: null })).toBe("Crema");
  });
});

describe("parseBoard: del JSON de kitchen_board a tarjetas", () => {
  const words = { takeout: "Para llevar", tableFallback: "Mesa" };
  const raw = {
    order_id: ORDER_A,
    round: 2,
    status: "preparing",
    version: 3,
    sent_at: "2026-11-18T12:00:00+00:00",
    preparing_at: "2026-11-18T12:01:00+00:00",
    ready_at: null,
    kind: "takeout",
    table_name: null,
    takeout_number: 7,
    customer_name: "Ana",
    order_status: "open",
    lines: [
      {
        item_id: "x",
        name: "Quesadilla",
        qty: 2,
        note: "sin cebolla",
        voided: false,
        modifiers: [
          { name: "Rajas", section_name: "Guisado" },
          { name: "Crema", section_name: null },
        ],
      },
      { item_id: "y", name: "Agua", qty: 1, note: null, voided: true, modifiers: [] },
    ],
  };

  it("arma la tarjeta con etiqueta traducida, opciones y líneas anuladas, sin precios", () => {
    expect(parseBoard([raw], words)).toEqual([
      {
        orderId: ORDER_A,
        round: 2,
        label: "Para llevar 7 · Ana",
        sentAt: "2026-11-18T12:00:00+00:00",
        readyAt: null,
        status: "preparing",
        version: 3,
        lines: [
          { name: "Quesadilla", qty: 2, note: "sin cebolla", options: ["Guisado: Rajas", "Crema"], voided: false },
          { name: "Agua", qty: 1, note: null, options: [], voided: true },
        ],
      },
    ]);
  });

  it("descarta lo mal formado en vez de pintarlo; no es arreglo = vacío", () => {
    expect(parseBoard(null, words)).toEqual([]);
    expect(parseBoard({}, words)).toEqual([]);
    expect(parseBoard([{ ...raw, status: "otro" }, { ...raw, round: "1" }, { ...raw, order_id: 5 }, 3], words)).toEqual([]);
    const blankNote = parseBoard([{ ...raw, lines: [{ ...raw.lines[0], note: "  " }] }], words);
    expect(blankNote[0].lines[0].note).toBeNull();
  });
});

describe("modalidad de cocina", () => {
  it("solo printer o screen", () => {
    expect(KITCHEN_MODES).toEqual(["printer", "screen"]);
    expect(parseKitchenMode("printer")).toBe("printer");
    expect(parseKitchenMode("screen")).toBe("screen");
    for (const bad of ["Screen", "tablet", "", null, undefined, 1, {}]) expect(parseKitchenMode(bad)).toBeNull();
  });
});
