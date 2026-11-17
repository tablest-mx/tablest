import { describe, expect, it } from "vitest";
import {
  afterAttempt,
  backspace,
  canSubmit,
  CONFIRM_MS,
  confirmationKey,
  expireRetry,
  formatClockTime,
  isSameAttempt,
  newPad,
  photoStatusFor,
  pressDigit,
  punchOutcome,
  requestIdFor,
  RETRY_MS,
} from "@/lib/clock/pad-state";
import type { PunchDone, PunchResult } from "@/lib/clock/punch";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const D = "44444444-4444-4444-8444-444444444444";

const done = (over: Partial<PunchDone> = {}): PunchDone => ({
  entryId: "e",
  name: "Ana",
  kind: "in",
  occurredAt: "2026-11-13T15:12:00.000Z",
  timezone: "America/Cancun",
  lateMin: 0,
  photoStatus: "none",
  replayed: false,
  ...over,
});

const press = (s: ReturnType<typeof newPad>, digits: string) =>
  [...digits].reduce((acc, d) => pressDigit(acc, d), s);

describe("teclado del checador", () => {
  it("pressDigit no pasa de 6 y canSubmit solo de 4 a 6", () => {
    let s = newPad(A);
    expect(canSubmit(s)).toBe(false);
    s = press(s, "123");
    expect(canSubmit(s)).toBe(false);
    s = press(s, "4");
    expect(canSubmit(s)).toBe(true);
    s = press(s, "56789");
    expect(s.digits).toBe("123456");
    expect(canSubmit(s)).toBe(true);
    expect(backspace(s).digits).toBe("12345");
    expect(backspace(newPad(A)).digits).toBe("");
  });

  it("pressDigit ignora lo que no es un dígito ASCII", () => {
    const s = newPad(A);
    expect(pressDigit(s, "a").digits).toBe("");
    expect(pressDigit(s, "12").digits).toBe("");
    expect(pressDigit(s, "٣").digits).toBe("");
    expect(pressDigit(s, "").digits).toBe("");
  });
});

describe("request_id del intento", () => {
  it("da un id nuevo al cambiar los dígitos y el mismo al reintentar los mismos", () => {
    let n = 0;
    const ids = [B, C, D];
    const fresh = () => ids[n++];
    const first = requestIdFor(press(newPad(A), "1234"), fresh);
    expect(first.requestId).toBe(B);
    // Reintento del mismo intento: se vació el teclado y se tecleó lo mismo.
    const retry = requestIdFor(press({ ...first, digits: "" }, "1234"), fresh);
    expect(retry.requestId).toBe(B);
    expect(n).toBe(1);
    // Otros dígitos: otro intento.
    const other = requestIdFor(press({ ...retry, digits: "" }, "9876"), fresh);
    expect(other.requestId).toBe(C);
  });

  it("afterAttempt: el reintento conserva el id; el resto empieza de cero con id nuevo", () => {
    const sent = requestIdFor(press(newPad(A), "1234"), () => B);
    const retry = afterAttempt(sent, "retry_same", () => C);
    expect(retry.digits).toBe("");
    expect(retry.requestId).toBe(B);
    expect(requestIdFor(press(retry, "1234"), () => C).requestId).toBe(B);
    for (const o of ["done", "clear", "locked", "too_soon"] as const) {
      expect(afterAttempt(sent, o, () => C)).toEqual({ digits: "", requestId: C, sentDigits: null, sentAt: null });
    }
  });

  it("el reintento caduca: pasado RETRY_MS los mismos dígitos son un intento NUEVO", () => {
    const t0 = 1_000_000;
    const sent = requestIdFor(press(newPad(A), "1234"), () => B, t0);
    expect(sent.sentAt).toBe(t0);
    const failed = afterAttempt(sent, "retry_same", () => C);
    // Dentro de la ventana: mismo intento, mismo id.
    const soon = press(failed, "1234");
    expect(isSameAttempt(soon, t0 + RETRY_MS)).toBe(true);
    expect(requestIdFor(soon, () => C, t0 + RETRY_MS).requestId).toBe(B);
    // Pasada la ventana (p. ej. Ana vuelve horas después a checar salida): id nuevo.
    expect(isSameAttempt(soon, t0 + RETRY_MS + 1)).toBe(false);
    const late = requestIdFor(soon, () => D, t0 + 8 * 60 * 60 * 1000);
    expect(late.requestId).toBe(D);
    expect(late.sentAt).toBe(t0 + 8 * 60 * 60 * 1000);
  });

  it("la ventana de reintento es de unos pocos minutos", () => {
    expect(RETRY_MS).toBeGreaterThanOrEqual(30_000);
    expect(RETRY_MS).toBeLessThanOrEqual(2 * 60_000);
  });

  it("expireRetry: vence el intento guardado (borra el PIN de memoria) solo pasada la ventana", () => {
    const t0 = 5_000;
    const failed = afterAttempt(requestIdFor(press(newPad(A), "1234"), () => B, t0), "retry_same", () => C);
    expect(expireRetry(failed, t0 + 1000, () => D)).toBe(failed);
    expect(expireRetry(failed, t0 + RETRY_MS + 1, () => D)).toEqual({
      digits: "",
      requestId: D,
      sentDigits: null,
      sentAt: null,
    });
    // Conserva lo que se esté tecleando ahora.
    expect(expireRetry(press(failed, "98"), t0 + RETRY_MS + 1, () => D).digits).toBe("98");
    // Sin intento guardado no hay nada que vencer.
    const fresh = newPad(A);
    expect(expireRetry(fresh, t0 + 10 * RETRY_MS, () => D)).toBe(fresh);
  });

  it("isSameAttempt: dígitos distintos nunca son el mismo intento", () => {
    const sent = requestIdFor(press(newPad(A), "1234"), () => B, 0);
    expect(isSameAttempt({ ...sent, digits: "1235" }, 1)).toBe(false);
    expect(isSameAttempt(newPad(A), 0)).toBe(false);
  });
});

describe("resultado de la checada", () => {
  const bad = (error: Extract<PunchResult, { ok: false }>["error"]): PunchResult => ({ ok: false, error });

  it("punchOutcome para ok, failed, invalid_pin, locked, too_soon, inactive", () => {
    expect(punchOutcome({ ok: true, data: done() })).toBe("done");
    expect(punchOutcome(bad("failed"))).toBe("retry_same");
    expect(punchOutcome(bad("invalid_pin"))).toBe("clear");
    expect(punchOutcome(bad("inactive"))).toBe("clear");
    expect(punchOutcome(bad("forbidden"))).toBe("clear");
    expect(punchOutcome(bad("invalid"))).toBe("clear");
    expect(punchOutcome(bad("no_device"))).toBe("clear");
    expect(punchOutcome(bad("locked"))).toBe("locked");
    expect(punchOutcome(bad("too_soon"))).toBe("too_soon");
  });

  it("photoStatusFor: denied es declined, error es failed, ready sin captura es failed, off es none", () => {
    expect(photoStatusFor("denied", false)).toBe("declined");
    expect(photoStatusFor("error", false)).toBe("failed");
    expect(photoStatusFor("ready", false)).toBe("failed");
    expect(photoStatusFor("ready", true)).toBe("taken");
    expect(photoStatusFor("off", false)).toBe("none");
  });

  it("confirmationKey es in_late cuando lateMin > 0", () => {
    expect(confirmationKey(done({ lateMin: 12 }))).toBe("in_late");
    expect(confirmationKey(done({ lateMin: 0 }))).toBe("in");
    expect(confirmationKey(done({ lateMin: null }))).toBe("in");
    expect(confirmationKey(done({ kind: "out", lateMin: null }))).toBe("out");
    expect(confirmationKey(done({ kind: "out", lateMin: 5 }))).toBe("out");
  });

  it("la confirmación dura unos segundos", () => {
    expect(CONFIRM_MS).toBeGreaterThanOrEqual(3000);
    expect(CONFIRM_MS).toBeLessThanOrEqual(10000);
  });
});

describe("formatClockTime", () => {
  it("usa la zona de la sucursal, no la del servidor", () => {
    expect(formatClockTime("2026-11-13T15:12:00.000Z", "es", "America/Cancun")).toBe("10:12");
    expect(formatClockTime("2026-11-13T22:30:00.000Z", "es", "America/Cancun")).toBe("17:30");
    expect(formatClockTime("2026-11-13T22:30:00.000Z", "en", "America/Cancun")).toMatch(/^5:30\sPM$/);
    // Sin cero a la izquierda: "9:12", no "09:12".
    expect(formatClockTime("2026-11-13T14:12:00.000Z", "es", "America/Cancun")).toBe("9:12");
    expect(formatClockTime("2026-11-13T05:05:00.000Z", "es", "America/Cancun")).toBe("0:05");
    expect(formatClockTime("basura", "es", "America/Cancun")).toBe("");
  });
});
