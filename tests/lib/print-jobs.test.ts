import { describe, expect, it } from "vitest";
import { comandaUrl } from "@/lib/print/frame";
import { cleanPrintError, jobUrl, statusLabelKey, stationOnline, type PrintJob } from "@/lib/print/jobs";

const job = (over: Partial<PrintJob> = {}): PrintJob => ({ jobId: "j1", kind: "comanda", orderId: "o1", round: 2, reprint: false, ...over });

describe("stationOnline", () => {
  it("vista en los últimos 45 000 ms", () => {
    expect(stationOnline(1000, 45999)).toBe(true);
    expect(stationOnline(1000, 46000)).toBe(true);
    expect(stationOnline(1000, 46001)).toBe(false);
  });
  it("sin latido, fuera de línea", () => {
    expect(stationOnline(null, 1000)).toBe(false);
    expect(stationOnline(Number.NaN, 1000)).toBe(false);
  });
});

describe("jobUrl", () => {
  it("usa comandaUrl", () => {
    expect(jobUrl(job())).toBe(comandaUrl("o1", 2));
    expect(jobUrl(job({ reprint: true }))).toBe(comandaUrl("o1", 2, { reprint: true }));
  });
});

describe("statusLabelKey", () => {
  it("mapea estado y conexión", () => {
    expect(statusLabelKey("pending", true)).toBe("queued");
    expect(statusLabelKey("pending", false)).toBe("offline");
    expect(statusLabelKey("printing", false)).toBe("printing");
    expect(statusLabelKey("printed", false)).toBe("printed");
    expect(statusLabelKey("failed", true)).toBe("failed");
    expect(statusLabelKey("cancelled", true)).toBe("failed");
  });
});

describe("cleanPrintError", () => {
  it("recorta a 200 y quita caracteres de control", () => {
    expect(cleanPrintError("x".repeat(500))).toHaveLength(200);
    expect(cleanPrintError("a\u0000b\nc\u0007d")).toBe("a b c d");
    expect(cleanPrintError("   ")).toBe("error");
  });
});
