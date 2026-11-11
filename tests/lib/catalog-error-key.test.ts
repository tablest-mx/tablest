import { describe, expect, it } from "vitest";
import { catalogErrorKey } from "@/lib/catalog/error-key";

describe("catalogErrorKey", () => {
  it("conserva las seis llaves conocidas", () => {
    for (const k of ["unauthenticated", "forbidden", "invalid", "not_found", "conflict", "failed"]) {
      expect(catalogErrorKey(k)).toBe(k);
    }
  });
  it("cae en failed con llaves desconocidas o vacías", () => {
    expect(catalogErrorKey("rate_limited")).toBe("failed");
    expect(catalogErrorKey(undefined)).toBe("failed");
    expect(catalogErrorKey(null)).toBe("failed");
  });
});
