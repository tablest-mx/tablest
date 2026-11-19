import { describe, expect, it } from "vitest";
import { findOrphans, parseArgs } from "../../scripts/brand/sweep-orphans.mjs";

/** Personalización (revisión, G6): barrido de logos huérfanos (lógica pura). */

const ORG = "11111111-1111-4111-8111-111111111111";
const GONE = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2026-11-18T12:00:00Z");
const old = "2026-11-18T10:00:00Z";
const fresh = "2026-11-18T11:59:00Z";

type Orphan = { path: string; reason: string };

describe("findOrphans", () => {
  const files = [
    { path: `${ORG}/a.webp`, createdAt: old },
    { path: `${ORG}/a.png`, createdAt: old },
    { path: `${ORG}/viejo.webp`, createdAt: old },
    { path: `${ORG}/subiendo.webp`, createdAt: fresh },
    { path: `${GONE}/x.webp`, createdAt: old },
    { path: `suelto.txt`, createdAt: old },
  ];
  const profiles = [{ org_id: ORG, logo_path: `${ORG}/a.webp`, logo_mono_path: `${ORG}/a.png` }];

  it("lista lo que ninguna fila apunta; respeta la antigüedad mínima (subidas en curso)", () => {
    const r = findOrphans({ files, profiles, orgIds: [ORG], now: NOW, minAgeMs: 60 * 60 * 1000 });
    expect(r.orphans.map((o: Orphan) => o.path).sort()).toEqual([`${GONE}/x.webp`, `${ORG}/viejo.webp`, "suelto.txt"].sort());
    expect(r.orphans.find((o: Orphan) => o.path === `${GONE}/x.webp`)?.reason).toBe("org_missing");
    expect(r.orphans.find((o: Orphan) => o.path === `${ORG}/viejo.webp`)?.reason).toBe("unreferenced");
    expect(r.skippedRecent).toEqual([`${ORG}/subiendo.webp`]);
  });

  it("sin antigüedad mínima también cuenta lo reciente; los archivos en uso nunca salen", () => {
    const r = findOrphans({ files, profiles, orgIds: [ORG], now: NOW, minAgeMs: 0 });
    const paths = r.orphans.map((o: Orphan) => o.path);
    expect(paths).toContain(`${ORG}/subiendo.webp`);
    expect(paths).not.toContain(`${ORG}/a.webp`);
    expect(paths).not.toContain(`${ORG}/a.png`);
  });
});

describe("parseArgs", () => {
  it("por defecto solo lista, con 60 min de antigüedad mínima", () => {
    expect(parseArgs([])).toEqual({ delete: false, minAgeMinutes: 60, org: null });
  });
  it("--delete, --min-age-minutes=N y --org=<uuid>", () => {
    expect(parseArgs(["--delete", "--min-age-minutes=5", `--org=${ORG}`])).toEqual({
      delete: true,
      minAgeMinutes: 5,
      org: ORG,
    });
  });
  it("valores inválidos lanzan", () => {
    expect(() => parseArgs(["--min-age-minutes=-1"])).toThrow();
    expect(() => parseArgs(["--org=../x"])).toThrow();
    expect(() => parseArgs(["--borrar"])).toThrow();
  });
});
