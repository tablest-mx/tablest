/**
 * Generador pseudoaleatorio con semilla para las pruebas de propiedades (Clientes, Etapa 2).
 * Misma semilla → misma secuencia: un caso que falla se reproduce con
 * `PROPERTY_SEED=<semilla> npx vitest run <archivo>`. `PROPERTY_RUNS` cambia cuántos casos.
 */

/** mulberry32: 32 bits de estado, números en [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function envInt(name: string): number | null {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} debe ser un entero no negativo: "${raw}"`);
  return n;
}

/** Semilla de las propiedades: `PROPERTY_SEED` o 0x5e11. */
export function propertySeed(): number {
  return envInt("PROPERTY_SEED") ?? 0x5e11;
}

/** Cuántos casos corre una propiedad: `PROPERTY_RUNS` o `def`. */
export function propertyRuns(def: number): number {
  const n = envInt("PROPERTY_RUNS");
  return n === null || n === 0 ? def : n;
}

export type Rng = () => number;

/** Entero en [lo, hi], ambos incluidos. */
export const int = (rnd: Rng, lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));

/** Verdadero con probabilidad `p`. */
export const chance = (rnd: Rng, p: number): boolean => rnd() < p;

/** Un elemento de `xs` (no vacío). */
export function pick<T>(rnd: Rng, xs: readonly T[]): T {
  if (xs.length === 0) throw new Error("pick de una lista vacía");
  return xs[Math.floor(rnd() * xs.length)];
}
