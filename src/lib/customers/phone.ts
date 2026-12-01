// Normalizador de teléfono E.164 (puro, sin dependencias de servidor).

export type PhoneResult = { ok: true; e164: string } | { ok: false };

/** Mismo patrón que el check de la base. */
export const E164 = /^\+[1-9][0-9]{7,14}$/;

const ALLOWED = /^\+?[0-9 ().-]+$/;
const MX_NATIONAL = /^[2-9][0-9]{9}$/;

const INVALID: PhoneResult = { ok: false };

function mx(national: string): PhoneResult {
  return MX_NATIONAL.test(national)
    ? { ok: true, e164: `+52${national}` }
    : INVALID;
}

export function normalizePhone(raw: unknown): PhoneResult {
  if (typeof raw !== "string") return INVALID;
  const s = raw.trim();
  if (!s || !ALLOWED.test(s)) return INVALID;
  const plus = s.startsWith("+");
  const d = s.replace(/\D/g, "");

  if (plus) {
    if (!E164.test(`+${d}`)) return INVALID;
    if (d.startsWith("52")) {
      const rest = d.slice(2);
      if (rest.length === 10) return mx(rest);
      if (rest.length === 11 && rest.startsWith("1")) return mx(rest.slice(1));
      return INVALID;
    }
    return { ok: true, e164: `+${d}` };
  }

  if (d.length === 10) return mx(d);
  if (d.length === 12 && d.startsWith("52")) return mx(d.slice(2));
  if (d.length === 13 && d.startsWith("521")) return mx(d.slice(3));
  if (d.length === 13 && (d.startsWith("044") || d.startsWith("045")))
    return mx(d.slice(3));
  if (d.length === 12 && d.startsWith("01")) return mx(d.slice(2));
  return INVALID;
}

export function phoneLast4(e164: string): string {
  return e164.replace(/\D/g, "").slice(-4);
}

export function maskPhone(last4: string | null): string {
  return `••••${last4 ?? ""}`;
}
