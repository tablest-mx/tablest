import { describe, expect, it } from "vitest";
import {
  applyStatusChange,
  elapsedParts,
  KITCHEN_POLL_MS,
  nextMode,
  noticeKind,
  pollDecision,
  snapshotFrom,
  urgencyStyle,
} from "@/lib/kitchen/view";
import { nextAction, splitBoard, undoAction, type KitchenCard } from "@/lib/kitchen/board";

const card = (over: Partial<KitchenCard> = {}): KitchenCard => ({
  orderId: "11111111-1111-4111-8111-111111111111",
  round: 1,
  label: "Mesa 1",
  sentAt: "2026-11-18T12:00:00.000Z",
  readyAt: null,
  status: "new",
  version: 0,
  lines: [],
  ...over,
});

describe("sondeo de la pantalla de cocina", () => {
  it("consulta cada 3 a 5 segundos", () => {
    expect(KITCHEN_POLL_MS).toBeGreaterThanOrEqual(3000);
    expect(KITCHEN_POLL_MS).toBeLessThanOrEqual(5000);
  });
});

describe("elapsedParts", () => {
  it("separa horas y minutos", () => {
    expect(elapsedParts(0)).toEqual({ hours: 0, minutes: 0 });
    expect(elapsedParts(59)).toEqual({ hours: 0, minutes: 59 });
    expect(elapsedParts(60)).toEqual({ hours: 1, minutes: 0 });
    expect(elapsedParts(135)).toEqual({ hours: 2, minutes: 15 });
  });
  it("lo raro cuenta como cero", () => {
    expect(elapsedParts(-4)).toEqual({ hours: 0, minutes: 0 });
    expect(elapsedParts(Number.NaN)).toEqual({ hours: 0, minutes: 0 });
  });
});

describe("urgencyStyle", () => {
  it("cada nivel trae su texto (no solo color) y clases distintas con colores del sistema", () => {
    const n = urgencyStyle("normal");
    const l = urgencyStyle("late");
    const o = urgencyStyle("overdue");
    expect([n.labelKey, l.labelKey, o.labelKey]).toEqual(["normal", "late", "overdue"]);
    expect(new Set([n.card, l.card, o.card]).size).toBe(3);
    expect(new Set([n.pill, l.pill, o.pill]).size).toBe(3);
    expect(l.pill).toContain("warn-ink");
    expect(o.pill).toContain("danger");
  });
});

describe("applyStatusChange (cambio inmediato en pantalla)", () => {
  const a = card({ round: 1 });
  const b = card({ round: 2, sentAt: "2026-11-18T12:05:00.000Z" });

  it("cambia estado y versión solo de esa ronda", () => {
    const out = applyStatusChange([a, b], { orderId: a.orderId, round: 1 }, "preparing", 1, "2026-11-18T12:06:00.000Z");
    expect(out[0]).toMatchObject({ status: "preparing", version: 1, readyAt: null });
    expect(out[1]).toEqual(b);
    expect(a.status).toBe("new");
  });

  it("al quedar lista guarda la hora; al deshacer la quita", () => {
    const ready = applyStatusChange([a], { orderId: a.orderId, round: 1 }, "ready", 2, "2026-11-18T12:07:00.000Z");
    expect(ready[0].readyAt).toBe("2026-11-18T12:07:00.000Z");
    expect(splitBoard(ready).ready).toHaveLength(1);
    const back = applyStatusChange(ready, { orderId: a.orderId, round: 1 }, "preparing", 3, "2026-11-18T12:08:00.000Z");
    expect(back[0].readyAt).toBeNull();
    expect(splitBoard(back).open).toHaveLength(1);
  });

  it("una ronda que ya no está no inventa tarjetas", () => {
    expect(applyStatusChange([a], { orderId: a.orderId, round: 9 }, "ready", 1, "x")).toEqual([a]);
  });
});

describe("noticeKind", () => {
  it("otra pantalla ganó: aviso de que se actualizó", () => {
    expect(noticeKind("stale")).toBe("changed");
    expect(noticeKind("conflict")).toBe("changed");
  });
  it("sin sesión o permiso: aviso de acceso", () => {
    for (const k of ["unauthenticated", "no_device", "forbidden"] as const) expect(noticeKind(k)).toBe("session");
  });
  it("lo demás: falla genérica", () => {
    for (const k of ["failed", "invalid", "not_found"] as const) expect(noticeKind(k)).toBe("failed");
  });
});

describe("botones de la tarjeta", () => {
  it("el botón principal y deshacer apuntan a claves de texto que existen", () => {
    expect(nextAction("new")?.labelKey).toBe("start");
    expect(nextAction("preparing")?.labelKey).toBe("ready");
    expect(undoAction("ready")?.labelKey).toBe("undo");
  });
});

describe("pollDecision (un sondeo que empezó antes de una acción no toca la pantalla)", () => {
  it("si la época cambió se ignora, haya salido bien o mal (no marca 'sin conexión')", () => {
    expect(pollDecision(1, 2, { ok: true })).toEqual({ kind: "ignore" });
    expect(pollDecision(1, 2, { ok: false, error: "failed" })).toEqual({ kind: "ignore" });
  });
  it("misma época: aplica, o falla con el error", () => {
    expect(pollDecision(3, 3, { ok: true })).toEqual({ kind: "apply" });
    expect(pollDecision(3, 3, { ok: false, error: "failed" })).toEqual({ kind: "fail", error: "failed" });
  });
});

describe("nextMode (modalidad desconocida: la última conocida)", () => {
  it("sin lectura conserva la anterior; con lectura, la nueva", () => {
    expect(nextMode("screen", null)).toBe("screen");
    expect(nextMode("printer", null)).toBe("printer");
    expect(nextMode("screen", "printer")).toBe("printer");
  });
});

describe("snapshotFrom (tablero y modalidad del servidor)", () => {
  const cards = [card()];
  it("si la modalidad falla pero el tablero responde, hay tarjetas con modalidad desconocida (null)", () => {
    expect(snapshotFrom({ ok: true, data: cards }, { ok: false, error: "failed" }, 5)).toEqual({
      ok: true,
      data: { cards, mode: null, serverNow: 5 },
    });
  });
  it("si el tablero falla, el error del tablero", () => {
    expect(snapshotFrom({ ok: false, error: "forbidden" }, { ok: true, data: "screen" }, 5)).toEqual({
      ok: false,
      error: "forbidden",
    });
  });
  it("los dos bien: tarjetas y modalidad", () => {
    expect(snapshotFrom({ ok: true, data: cards }, { ok: true, data: "printer" }, 7)).toEqual({
      ok: true,
      data: { cards, mode: "printer", serverNow: 7 },
    });
  });
});
