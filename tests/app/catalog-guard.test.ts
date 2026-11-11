import { describe, expect, it } from "vitest";
import { canSeeCatalog } from "@/lib/catalog/access";

describe("canSeeCatalog", () => {
  it("true solo con catalog.manage", () => {
    expect(canSeeCatalog(["catalog.manage"])).toBe(true);
    expect(canSeeCatalog(["sale.cancel", "catalog.manage"])).toBe(true);
  });
  it("false sin él", () => {
    expect(canSeeCatalog([])).toBe(false);
    expect(canSeeCatalog(["settings.manage", "staff.manage", "catalog.view"])).toBe(false);
    expect(canSeeCatalog(undefined as unknown as string[])).toBe(false);
  });
});
