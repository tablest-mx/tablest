import { describe, expect, it } from "vitest";
import { DEFAULT_PROGRAM, parseProgramInput, toRpcConfig, type ProgramConfig } from "@/lib/customers/program";

const u = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const input = (over: Record<string, unknown> = {}) => ({ ...DEFAULT_PROGRAM, earn: { products: [u(1)], categories: [] }, ...over });

describe("DEFAULT_PROGRAM", () => {
  it("coincide con los valores por omisión de la tabla", () => {
    expect(DEFAULT_PROGRAM).toEqual({
      active: false,
      stampsRequired: 10,
      rewardCapCents: null,
      maxRewardsPerOrder: 1,
      maxStampsPerOrder: 10,
      stampsExpireDays: null,
      promoItemsEarn: true,
      rewardItemsEarn: false,
      sameSaleRedeem: false,
      earn: { products: [], categories: [] },
      reward: { products: [], categories: [] },
    });
  });
});

describe("parseProgramInput", () => {
  it("acepta DEFAULT_PROGRAM (apagado, sin objetivos)", () => {
    expect(parseProgramInput(DEFAULT_PROGRAM)).toEqual(DEFAULT_PROGRAM);
  });

  it("acepta un programa activo con objetivos y topes en los límites", () => {
    const c = input({ active: true, stampsRequired: 100, maxRewardsPerOrder: 10, maxStampsPerOrder: 100, rewardCapCents: 10_000_000, stampsExpireDays: 3650 });
    expect(parseProgramInput(c)).toEqual(c);
    expect(parseProgramInput(input({ stampsRequired: 1, rewardCapCents: 1, stampsExpireDays: 1 }))).not.toBeNull();
  });

  it.each([
    ["stampsRequired 0", { stampsRequired: 0 }],
    ["stampsRequired 101", { stampsRequired: 101 }],
    ["stampsRequired decimal", { stampsRequired: 1.5 }],
    ["stampsRequired texto", { stampsRequired: "10" }],
    ["maxRewardsPerOrder 0", { maxRewardsPerOrder: 0 }],
    ["maxRewardsPerOrder 11", { maxRewardsPerOrder: 11 }],
    ["maxStampsPerOrder 101", { maxStampsPerOrder: 101 }],
    ["rewardCapCents 0", { rewardCapCents: 0 }],
    ["rewardCapCents 10000001", { rewardCapCents: 10_000_001 }],
    ["stampsExpireDays 0", { stampsExpireDays: 0 }],
    ["stampsExpireDays 3651", { stampsExpireDays: 3651 }],
    ["active no booleano", { active: "si" }],
    ["promoItemsEarn no booleano", { promoItemsEarn: 1 }],
    ["id que no es UUID", { earn: { products: ["x"], categories: [] } }],
    ["objetivos que no son lista", { reward: { products: "x", categories: [] } }],
  ])("rechaza %s", (_n, over) => {
    expect(parseProgramInput(input(over))).toBeNull();
  });

  it("rechaza 501 ids en una lista y acepta 500", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => u(i + 1));
    expect(parseProgramInput(input({ earn: { products: many(501), categories: [] } }))).toBeNull();
    expect(parseProgramInput(input({ earn: { products: many(500), categories: [] } }))).not.toBeNull();
  });

  it("rechaza active sin ningún objetivo earn (aunque haya de premio)", () => {
    expect(parseProgramInput(input({ active: true, earn: { products: [], categories: [] }, reward: { products: [u(2)], categories: [] } }))).toBeNull();
    expect(parseProgramInput(input({ active: true, earn: { products: [], categories: [u(3)] } }))).not.toBeNull();
  });

  it("deduplica ids (sin distinguir mayúsculas)", () => {
    const r = parseProgramInput(input({ earn: { products: [u(1), u(1).toUpperCase(), u(2)], categories: [] } }));
    expect(r?.earn.products).toEqual([u(1), u(2)]);
  });

  it("no acepta nulos ni formas que no son objeto", () => {
    for (const v of [null, undefined, "x", 5, [], {}]) expect(parseProgramInput(v)).toBeNull();
  });
});

describe("toRpcConfig", () => {
  it("produce las llaves exactas de loyalty_program_save", () => {
    const c: ProgramConfig = { ...DEFAULT_PROGRAM, active: true, rewardCapCents: 5000, stampsExpireDays: 90, earn: { products: [u(1)], categories: [u(2)] }, reward: { products: [], categories: [u(3)] } };
    expect(toRpcConfig(c)).toEqual({
      active: true,
      stamps_required: 10,
      reward_cap_cents: 5000,
      max_rewards_per_order: 1,
      max_stamps_per_order: 10,
      stamps_expire_days: 90,
      promo_items_earn: true,
      reward_items_earn: false,
      same_sale_redeem: false,
      earn: { products: [u(1)], categories: [u(2)] },
      reward: { products: [], categories: [u(3)] },
    });
  });
});
