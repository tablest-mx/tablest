// Aritmética entera exacta del costeo (uso interno de la librería de inventario).
//
// Los costos van en centésimas de centavo (cc) y las cantidades en milésimas de la unidad
// base, así que un producto como `qty × costo × factor` puede pasar de 2^53 (≈ 9.007e15) y el
// flotante dejaría de ser exacto. Todo producto y división intermedios se hacen con BigInt,
// sin tope intermedio; el ÚNICO tope es el del resultado, que debe caber en un entero seguro
// de JavaScript (`Number.MAX_SAFE_INTEGER`, ≈ $90 mil millones expresado en cc). Si no cabe se
// lanza RangeError: un costo falso sería peor que un error.
//
// Sin literales BigInt (`1n`): el `target` de tsconfig es ES2017.
// No importa nada: sirve igual en cliente, servidor y seed.

export const ZERO = BigInt(0);
export const ONE = BigInt(1);
const TWO = BigInt(2);

/** Entero seguro y ≥ `min`; si no, RangeError con el nombre del argumento. */
export function assertSafeInt(value: number, name: string, min = 0): void {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new RangeError(`${name} debe ser un entero seguro ≥ ${min}`);
  }
}

/** `floor(n / d)` para `d > 0` (la división de BigInt trunca hacia cero). */
export function floorDiv(n: bigint, d: bigint): bigint {
  const q = n / d;
  return n % d !== ZERO && n < ZERO ? q - ONE : q;
}

/**
 * `n / d` redondeado con mitades hacia arriba (hacia +∞, `floor(n/d + 1/2)`), para `d > 0`.
 * Es la misma regla que `_inventory_change_bps` en la base; con `n ≥ 0` es el "half-up" usual.
 */
export function roundHalfUp(n: bigint, d: bigint): bigint {
  return floorDiv(n * TWO + d, d * TWO);
}

/** `ceil(n / d)` para `d > 0`. */
export function ceilDiv(n: bigint, d: bigint): bigint {
  return -floorDiv(-n, d);
}

/** BigInt → number, o RangeError si no cabe en un entero seguro. */
export function toSafeNumber(value: bigint, name: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new RangeError(`${name} no cabe en un entero seguro`);
  return n;
}

export function gcd(a: bigint, b: bigint): bigint {
  let x = a < ZERO ? -a : a;
  let y = b < ZERO ? -b : b;
  while (y !== ZERO) [x, y] = [y, x % y];
  return x;
}

export function lcm(a: bigint, b: bigint): bigint {
  return (a / gcd(a, b)) * b;
}
