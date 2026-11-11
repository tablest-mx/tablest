import { describe, expect, it } from "vitest";
import { describeSelection } from "@/lib/catalog/describe";

describe("describeSelection", () => {
  it("obligatorio cuando min = max >= 1", () => {
    expect(describeSelection(1, 1, "es")).toBe("Obligatorio, elige 1");
    expect(describeSelection(2, 2, "en")).toBe("Required, choose 2");
  });
  it("rango cuando min >= 1 y max > min", () => {
    expect(describeSelection(1, 3, "es")).toBe("Elige de 1 a 3");
    expect(describeSelection(1, 3, "en")).toBe("Choose 1 to 3");
  });
  it("opcional cuando min = 0", () => {
    expect(describeSelection(0, 10, "es")).toBe("Opcional, hasta 10");
    expect(describeSelection(0, 5, "en")).toBe("Optional, up to 5");
  });
});
