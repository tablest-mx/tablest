import { describe, expect, it } from "vitest";
import {
  E164,
  maskPhone,
  normalizePhone,
  phoneLast4,
} from "@/lib/customers/phone";

describe("normalizePhone", () => {
  const mx = [
    "998 123 4567",
    "(998) 123-4567",
    "998.123.4567",
    "529981234567",
    "5219981234567",
    "+52 1 998 123 4567",
    "+52 998 123 4567",
    "0449981234567",
    "0459981234567",
    "019981234567",
    "  9981234567  ",
  ];
  it.each(mx)("normaliza %j a +529981234567", (raw) => {
    expect(normalizePhone(raw)).toEqual({ ok: true, e164: "+529981234567" });
  });

  it("acepta números internacionales con +", () => {
    expect(normalizePhone("+1 415 555 2671")).toEqual({
      ok: true,
      e164: "+14155552671",
    });
    expect(normalizePhone("+44 20 7946 0958")).toEqual({
      ok: true,
      e164: "+442079460958",
    });
  });

  const bad: unknown[] = [
    "",
    "   ",
    null,
    42,
    "12345",
    "99812345678",
    "0981234567",
    "1981234567",
    "+0123456789",
    "+1234567",
    "+1234567890123456",
    "998-123-456a",
    "+52 998 123 456",
    "+52 0 998 123 4567",
    "1234567890123456",
    "++529981234567",
  ];
  it.each(bad)("rechaza %j", (raw) => {
    expect(normalizePhone(raw)).toEqual({ ok: false });
  });

  it("todo resultado ok cumple E164", () => {
    for (const raw of mx) {
      const r = normalizePhone(raw);
      expect(r.ok && E164.test(r.e164)).toBe(true);
    }
  });
});

describe("phoneLast4 y maskPhone", () => {
  it("toma los últimos 4 dígitos", () => {
    expect(phoneLast4("+529981234567")).toBe("4567");
  });
  it("enmascara", () => {
    expect(maskPhone("4567")).toBe("••••4567");
    expect(maskPhone(null)).toBe("••••");
  });
});
