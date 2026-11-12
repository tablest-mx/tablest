import { describe, expect, it } from "vitest";
import { boardErrorKey, mapRpcError, orderErrorKey, ORDER_ERROR_KEYS } from "@/lib/orders/errors";

describe("mapRpcError", () => {
  it.each([
    "stale",
    "no_open_shift",
    "shift_already_open",
    "open_orders",
    "invalid",
    "not_found",
    "conflict",
  ])("el mensaje %s se mapea a sí mismo", (message) => {
    expect(mapRpcError({ code: "P0001", message })).toBe(message);
  });

  it("42501 es forbidden, con o sin mensaje", () => {
    expect(mapRpcError({ code: "42501", message: "forbidden" })).toBe("forbidden");
    expect(mapRpcError({ code: "42501", message: "new row violates row-level security" })).toBe(
      "forbidden",
    );
  });

  it("fuera de rango (22003), texto inválido (22P02) y mensaje invalid son invalid", () => {
    expect(mapRpcError({ code: "22003", message: "value out of range for type integer" })).toBe(
      "invalid",
    );
    expect(mapRpcError({ code: "22P02", message: "invalid input syntax for type uuid" })).toBe(
      "invalid",
    );
  });

  it.each(["22021", "22001", "22P05"])("texto que la base no acepta (%s) es invalid", (code) => {
    expect(mapRpcError({ code, message: "texto" })).toBe("invalid");
  });

  it("23503 (referencia rota) es conflict", () => {
    expect(mapRpcError({ code: "23503", message: "violates foreign key" })).toBe("conflict");
  });

  it("lo desconocido es failed y nunca devuelve el texto crudo", () => {
    const r = mapRpcError({ code: "XX000", message: "relation orders secret does not exist" });
    expect(r).toBe("failed");
    expect(mapRpcError({ code: "P0001", message: "otra cosa" })).toBe("failed");
    expect(mapRpcError({ message: "stale!" })).toBe("failed");
    expect(mapRpcError({})).toBe("failed");
  });

  it("null y undefined son failed", () => {
    expect(mapRpcError(null)).toBe("failed");
    expect(mapRpcError(undefined)).toBe("failed");
  });
});

describe("orderErrorKey", () => {
  it("deja pasar las once llaves y cae en failed con lo demás", () => {
    expect(ORDER_ERROR_KEYS).toHaveLength(11);
    for (const k of ORDER_ERROR_KEYS) expect(orderErrorKey(k)).toBe(k);
    expect(orderErrorKey("raro")).toBe("failed");
    expect(orderErrorKey(undefined)).toBe("failed");
    expect(orderErrorKey(42)).toBe("failed");
  });
});

describe("boardErrorKey", () => {
  it("un empleado sin cookie de caja (unauthenticated) ve la invitación a vincular", () => {
    expect(boardErrorKey("unauthenticated")).toBe("no_device");
    expect(boardErrorKey("no_device")).toBe("no_device");
  });
  it("lo demás se queda igual y lo desconocido es failed", () => {
    expect(boardErrorKey("forbidden")).toBe("forbidden");
    expect(boardErrorKey("open_orders")).toBe("open_orders");
    expect(boardErrorKey("raro")).toBe("failed");
  });
});
