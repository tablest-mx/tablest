import { describe, expect, it } from "vitest";
import {
  displayNameOf,
  reasonOf,
  STAMP_ADJUST_NEGATIVE_OFFSET,
  stampAdjustAuthAmount,
  stampDeltaOf,
} from "@/lib/customers/validate";
import { mapCustomerRpcError } from "@/lib/customers/errors";
import { CUSTOMER_NOTICE_VERSION } from "@/lib/customers/notice";

describe("mapCustomerRpcError", () => {
  it("rate_limited por mensaje; lo demás como cuentas", () => {
    expect(mapCustomerRpcError({ code: "P0001", message: "rate_limited" })).toBe("rate_limited");
    expect(mapCustomerRpcError({ code: "42501" })).toBe("forbidden");
    expect(mapCustomerRpcError({ code: "P0001", message: "stale" })).toBe("stale");
    expect(mapCustomerRpcError({ code: "P0001", message: "otra cosa" })).toBe("failed");
    expect(mapCustomerRpcError(null)).toBe("failed");
  });
});

describe("displayNameOf", () => {
  it("recorta, vacío es null, inválido es undefined", () => {
    expect(displayNameOf("  Ana ")).toBe("Ana");
    expect(displayNameOf("")).toBeNull();
    expect(displayNameOf("   ")).toBeNull();
    expect(displayNameOf(null)).toBeNull();
    expect(displayNameOf("a".repeat(60))).toBe("a".repeat(60));
    expect(displayNameOf("a".repeat(61))).toBeUndefined();
    expect(displayNameOf("A\tna")).toBeUndefined();
    expect(displayNameOf(5)).toBeUndefined();
  });
});

describe("stampDeltaOf", () => {
  it("entero -100..100 distinto de 0", () => {
    for (const bad of [0, 101, -101, 1.5, "3", null, NaN]) expect(stampDeltaOf(bad)).toBeNull();
    expect(stampDeltaOf(-100)).toBe(-100);
    expect(stampDeltaOf(100)).toBe(100);
    expect(stampDeltaOf(3)).toBe(3);
  });
});

describe("stampAdjustAuthAmount", () => {
  it("el importe del comprobante distingue el signo: +n → n, −n → 100000 + n", () => {
    expect(STAMP_ADJUST_NEGATIVE_OFFSET).toBe(100_000);
    expect(stampAdjustAuthAmount(10)).toBe(10);
    expect(stampAdjustAuthAmount(-10)).toBe(100_010);
    expect(stampAdjustAuthAmount(1)).toBe(1);
    expect(stampAdjustAuthAmount(100)).toBe(100);
    expect(stampAdjustAuthAmount(-1)).toBe(100_001);
    expect(stampAdjustAuthAmount(-100)).toBe(100_100);
  });
  it("+N y −N nunca comparten importe", () => {
    const seen = new Set<number>();
    for (let n = -100; n <= 100; n++) {
      if (n === 0) continue;
      const a = stampAdjustAuthAmount(n);
      expect(seen.has(a)).toBe(false);
      seen.add(a);
    }
  });
});

describe("reasonOf", () => {
  it("1..200 sin control, recortado", () => {
    expect(reasonOf("  canje manual ")).toBe("canje manual");
    expect(reasonOf("")).toBeNull();
    expect(reasonOf("a".repeat(201))).toBeNull();
    expect(reasonOf("a\nb")).toBeNull();
    expect(reasonOf(1)).toBeNull();
  });
});

it("versión del aviso", () => expect(CUSTOMER_NOTICE_VERSION).toBe("2026-11-30"));
