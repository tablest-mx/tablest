import { describe, expect, it } from "vitest";
import { customerSearchQuery } from "@/lib/customers/search";

describe("customerSearchQuery", () => {
  it("un teléfono con separadores se normaliza a cifras E.164", () => {
    expect(customerSearchQuery("998 123 4567")).toBe("529981234567");
    expect(customerSearchQuery("(998) 123-4567")).toBe("529981234567");
    expect(customerSearchQuery("+52 998 123 4567")).toBe("529981234567");
    expect(customerSearchQuery("+1 415 555 2671")).toBe("14155552671");
  });
  it("teléfono que no se puede normalizar: solo las cifras", () => {
    expect(customerSearchQuery("123-4567")).toBe("1234567");
  });
  it("nombres y búsquedas cortas quedan tal cual", () => {
    expect(customerSearchQuery("Ana")).toBe("Ana");
    expect(customerSearchQuery("  Ana López ")).toBe("Ana López");
    expect(customerSearchQuery("998 12")).toBe("998 12");
    expect(customerSearchQuery("4567")).toBe("4567");
    expect(customerSearchQuery("Ana 998 123 4567")).toBe("Ana 998 123 4567");
  });
});
