import { afterEach, describe, expect, it, vi } from "vitest";
import { isBadInputCode } from "@/lib/db-error-codes";
import { dbFail } from "@/lib/catalog/service-core";
import { mapRpcError } from "@/lib/orders/errors";

const BAD_INPUT = ["22003", "22P02", "22021", "22001", "22P05"];

afterEach(() => vi.restoreAllMocks());

describe("dbFail (catálogo)", () => {
  it("entradas malas de Postgres son invalid y no ensucian el log", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const code of BAD_INPUT) {
      expect(dbFail({ code }, "t")).toEqual({ ok: false, error: "invalid" });
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it("mismo criterio que las cuentas (mapRpcError)", () => {
    for (const code of BAD_INPUT) {
      expect(isBadInputCode(code)).toBe(true);
      expect(mapRpcError({ code })).toBe("invalid");
    }
    for (const code of ["", "42P01", "57014", undefined]) expect(isBadInputCode(code)).toBe(false);
  });

  it("los demás códigos conservan su mapeo", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(dbFail({ code: "42501" }, "t")).toEqual({ ok: false, error: "forbidden" });
    expect(dbFail({ code: "23505" }, "t")).toEqual({ ok: false, error: "conflict" });
    expect(dbFail({ code: "23514" }, "t")).toEqual({ ok: false, error: "invalid" });
    expect(dbFail({ code: "PGRST116" }, "t")).toEqual({ ok: false, error: "not_found" });
    expect(dbFail({ code: "XX000" }, "t")).toEqual({ ok: false, error: "failed" });
  });
});
