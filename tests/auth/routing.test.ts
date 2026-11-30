import { describe, expect, it } from "vitest";
import { isStaffAccount, staffOrgId } from "@/lib/auth/accounts";
import { decideRoute, kitchenHome } from "@/lib/auth/routing";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

/** Sesión de dueño/gerente con correo (o sin sesión): a dónde redirige, o null. */
const route = (pathname: string, hasUser: boolean, deviceLinked: boolean) =>
  decideRoute({ pathname, hasUser, deviceOrgId: deviceLinked ? ORG_A : null })?.redirect ?? null;

describe("rutas del proxy", () => {
  it("sin sesión y sin vinculación: lo protegido va a /login; lo público pasa", () => {
    for (const path of ["/dashboard", "/staff", "/caja", "/caja/link", "/algo/nuevo"]) {
      expect(route(path, false, false), path).toBe("/login");
    }
    for (const path of ["/", "/login", "/register"]) {
      expect(route(path, false, false), path).toBeNull();
    }
  });

  it("computadora de caja vinculada y bloqueada: todo va a la pantalla de PIN, menos login y registro", () => {
    for (const path of ["/", "/dashboard", "/staff", "/caja", "/caja/link", "/algo/nuevo"]) {
      expect(route(path, false, true), path).toBe("/caja/unlock");
    }
    expect(route("/caja/unlock", false, true)).toBeNull();
    // El dueño o gerente debe poder entrar con correo desde la caja.
    expect(route("/login", false, true)).toBeNull();
    expect(route("/register", false, true)).toBeNull();
  });

  it("la pantalla de PIN no existe sin vinculación", () => {
    expect(route("/caja/unlock", false, false)).toBe("/login");
  });

  it("con sesión: pasa todo, y la pantalla de PIN manda a la caja", () => {
    for (const linked of [true, false]) {
      for (const path of ["/", "/dashboard", "/staff", "/caja", "/caja/link", "/login", "/register"]) {
        expect(route(path, true, linked), path).toBeNull();
      }
      expect(route("/caja/unlock", true, linked)).toBe("/caja");
    }
  });

  it("una ruta que solo empieza parecido a una pública no es pública", () => {
    for (const path of ["/loginx", "/login-admin", "/registerx", "/caja/unlockx"]) {
      expect(route(path, false, false), path).toBe("/login");
      expect(route(path, false, true), path).toBe("/caja/unlock");
    }
    // Subrutas de las públicas sí lo son.
    expect(route("/login/algo", false, false)).toBeNull();
  });

  it("nunca pide cerrar la sesión de una cuenta con correo", () => {
    for (const deviceOrgId of [null, ORG_A, ORG_B]) {
      for (const path of ["/", "/dashboard", "/caja", "/caja/unlock", "/login"]) {
        const decision = decideRoute({ pathname: path, hasUser: true, deviceOrgId, staffAccount: false });
        expect(decision?.signOut ?? false, `${path} ${deviceOrgId}`).toBe(false);
      }
    }
  });
});

describe("una cuenta de empleado solo vale en una caja vinculada a su negocio", () => {
  const staff = (
    pathname: string,
    deviceOrgId: string | null,
    staffOrg: string | null = ORG_A,
    deviceRegistered = true,
  ) =>
    decideRoute({
      pathname,
      hasUser: true,
      deviceOrgId,
      staffAccount: true,
      staffOrgId: staffOrg,
      deviceRegistered,
      staffRole: "cashier",
    });
  const PATHS = ["/", "/caja", "/dashboard", "/staff", "/caja/link", "/caja/unlock", "/login", "/register"];

  it("en la caja de su negocio pasa (y la pantalla de PIN lo manda a la caja)", () => {
    for (const path of PATHS.filter((p) => p !== "/caja/unlock")) {
      expect(staff(path, ORG_A), path).toBeNull();
    }
    expect(staff("/caja/unlock", ORG_A)).toEqual({ redirect: "/caja" });
  });

  it("sin cookie de vinculación válida (falta, venció o firma mala): se cierra la sesión y va a /login", () => {
    // verifyDevice devuelve null en los tres casos; el proxy pasa deviceOrgId = null.
    for (const path of PATHS) {
      expect(staff(path, null), path).toEqual({ redirect: "/login", signOut: true });
    }
  });

  it("en una caja vinculada a OTRO negocio: se cierra la sesión", () => {
    for (const path of PATHS) {
      expect(staff(path, ORG_B), path).toEqual({ redirect: "/login", signOut: true });
    }
  });

  it("equipo eliminado de Dispositivos (firma válida, sin fila): se cierra la sesión y va a /login", () => {
    for (const path of PATHS) {
      expect(staff(path, ORG_A, ORG_A, false), path).toEqual({ redirect: "/login", signOut: true });
    }
    // Sin la comprobación en base no se da por bueno el equipo.
    expect(
      decideRoute({ pathname: "/caja", hasUser: true, deviceOrgId: ORG_A, staffAccount: true, staffOrgId: ORG_A }),
    ).toEqual({ redirect: "/login", signOut: true });
  });

  it("un equipo eliminado no afecta a una sesión con correo (dueño o gerente)", () => {
    for (const path of ["/", "/dashboard", "/caja", "/dispositivos", "/caja/link"]) {
      expect(
        decideRoute({ pathname: path, hasUser: true, deviceOrgId: ORG_A, staffAccount: false, deviceRegistered: false }),
        path,
      ).toBeNull();
    }
  });

  it("si la cuenta no dice de qué negocio es, no se le cree: se cierra la sesión", () => {
    expect(staff("/caja", ORG_A, null)).toEqual({ redirect: "/login", signOut: true });
    expect(
      decideRoute({ pathname: "/caja", hasUser: true, deviceOrgId: ORG_A, staffAccount: true }),
    ).toEqual({ redirect: "/login", signOut: true });
  });
});

describe("/checador (reloj checador, Bloque 4)", () => {
  const PATHS = ["/checador", "/checador/algo"];

  it("con caja vinculada sin sesión pasa (no va a la pantalla de PIN)", () => {
    for (const path of PATHS) expect(route(path, false, true), path).toBeNull();
  });

  it("sin vinculación ni sesión va a /login", () => {
    for (const path of PATHS) expect(route(path, false, false), path).toBe("/login");
  });

  it("con sesión de empleado de su negocio en su caja pasa, sin cerrar la sesión", () => {
    for (const path of PATHS) {
      expect(
        decideRoute({
          pathname: path,
          hasUser: true,
          deviceOrgId: ORG_A,
          staffAccount: true,
          staffOrgId: ORG_A,
          deviceRegistered: true,
          staffRole: "waiter",
        }),
        path,
      ).toBeNull();
    }
  });

  it("con sesión de correo pasa, con o sin caja vinculada", () => {
    for (const linked of [true, false]) expect(route("/checador", true, linked)).toBeNull();
  });

  it("una cuenta de empleado fuera de su caja sigue cerrándose también en /checador", () => {
    expect(
      decideRoute({ pathname: "/checador", hasUser: true, deviceOrgId: ORG_B, staffAccount: true, staffOrgId: ORG_A }),
    ).toEqual({ redirect: "/login", signOut: true });
    expect(
      decideRoute({ pathname: "/checador", hasUser: true, deviceOrgId: null, staffAccount: true, staffOrgId: ORG_A }),
    ).toEqual({ redirect: "/login", signOut: true });
  });

  it("una ruta que solo empieza parecido no es el checador", () => {
    expect(route("/checadorx", false, true)).toBe("/caja/unlock");
  });
});

describe("isStaffAccount", () => {
  const STAFF = { staff: true, org_id: ORG_A };

  it("reconoce la cuenta interna por el dominio reservado, sin importar mayúsculas", () => {
    expect(
      isStaffAccount({ email: "0b1c2d3e-0000-4000-8000-000000000000@staff.invalid", app_metadata: STAFF }),
    ).toBe(true);
    expect(isStaffAccount({ email: "X@STAFF.INVALID", app_metadata: STAFF })).toBe(true);
  });

  it("el dominio solo no basta: exige la marca app_metadata.staff, igual que la base", () => {
    expect(isStaffAccount({ email: "x@staff.invalid" })).toBe(false);
    expect(isStaffAccount({ email: "x@staff.invalid", app_metadata: {} })).toBe(false);
    expect(isStaffAccount({ email: "x@staff.invalid", app_metadata: { staff: "true" } })).toBe(false);
    expect(isStaffAccount({ email: "x@staff.invalid", app_metadata: null })).toBe(false);
  });

  it("una cuenta con correo real, sin correo o inexistente no es interna, aunque traiga la marca", () => {
    expect(isStaffAccount({ email: "ana@ejemplo.mx", app_metadata: STAFF })).toBe(false);
    expect(isStaffAccount({ email: "ana@staff.invalid.mx", app_metadata: STAFF })).toBe(false);
    expect(isStaffAccount({ email: "staff.invalid@ejemplo.mx", app_metadata: STAFF })).toBe(false);
    expect(isStaffAccount({ email: null, app_metadata: STAFF })).toBe(false);
    expect(isStaffAccount({})).toBe(false);
    expect(isStaffAccount(null)).toBe(false);
  });

  it("staffOrgId: el negocio de la cuenta interna; null para cualquier otra", () => {
    expect(staffOrgId({ email: "x@staff.invalid", app_metadata: { staff: true, org_id: ORG_A.toUpperCase() } })).toBe(ORG_A);
    expect(staffOrgId({ email: "x@staff.invalid", app_metadata: { staff: true } })).toBeNull();
    expect(staffOrgId({ email: "ana@ejemplo.mx", app_metadata: STAFF })).toBeNull();
  });
});

describe("cocina (/cocina) y el puesto de cocina", () => {
  /** Sesión de empleado con PIN en la caja de su negocio, con su puesto leído de la base. */
  const pinUser = (pathname: string, staffRole: string | null, kitchenAccess?: boolean) =>
    decideRoute({
      pathname,
      hasUser: true,
      deviceOrgId: ORG_A,
      staffAccount: true,
      staffOrgId: ORG_A,
      deviceRegistered: true,
      staffRole,
      kitchenAccess,
    });
  const OTHER = ["/", "/caja", "/caja/cuenta/x", "/caja/ventas", "/caja/turno", "/dashboard", "/catalog", "/catalog/products", "/equipo", "/equipo/empleados", "/staff", "/settings/impresion", "/dispositivos", "/imprimir", "/checador", "/login", "/register", "/cocinax"];

  it("el cocinero solo entra a /cocina: todo lo demás lo manda a /cocina, sin cerrar su sesión", () => {
    expect(pinUser("/cocina", "cook")).toBeNull();
    expect(pinUser("/cocina/algo", "cook")).toBeNull();
    for (const path of OTHER) expect(pinUser(path, "cook"), path).toEqual({ redirect: "/cocina" });
    // La pantalla de PIN con sesión abierta también lo lleva a su pantalla.
    expect(pinUser("/caja/unlock", "cook")).toEqual({ redirect: "/cocina" });
  });

  it("al cocinero no le sirve el permiso de otra cosa: aunque kitchenAccess falte, su casa es /cocina", () => {
    expect(pinUser("/cocina", "cook", false)).toBeNull();
    expect(pinUser("/caja", "cook", true)).toEqual({ redirect: "/cocina" });
  });

  it("cajero o mesero sin el permiso de cocina no entran a /cocina (van a la caja); con el permiso sí", () => {
    for (const role of ["cashier", "waiter"]) {
      expect(pinUser("/cocina", role), role).toEqual({ redirect: "/caja" });
      expect(pinUser("/cocina", role, false), role).toEqual({ redirect: "/caja" });
      expect(pinUser("/cocina/x", role, false), role).toEqual({ redirect: "/caja" });
      expect(pinUser("/cocina", role, true), role).toBeNull();
      // Lo demás no cambia para ellos.
      expect(pinUser("/caja", role), role).toBeNull();
      expect(pinUser("/caja/unlock", role), role).toEqual({ redirect: "/caja" });
    }
  });

  it("una cuenta de empleado cuyo puesto no se pudo leer o no es de PIN: se cierra la sesión", () => {
    for (const role of [null, undefined, "owner", "manager", "chef", ""]) {
      for (const path of ["/caja", "/cocina", "/checador"]) {
        expect(pinUser(path, role as string | null), `${path} ${role}`).toEqual({ redirect: "/login", signOut: true });
      }
    }
  });

  it("dueño o gerente con correo entran a /cocina si tienen el permiso; sin él, al panel", () => {
    for (const deviceOrgId of [null, ORG_A]) {
      expect(decideRoute({ pathname: "/cocina", hasUser: true, deviceOrgId, kitchenAccess: true })).toBeNull();
      expect(decideRoute({ pathname: "/cocina", hasUser: true, deviceOrgId, kitchenAccess: false })).toEqual({
        redirect: "/dashboard",
      });
      expect(decideRoute({ pathname: "/cocina", hasUser: true, deviceOrgId })).toEqual({ redirect: "/dashboard" });
      // Fuera de /cocina nada cambia para ellos.
      expect(decideRoute({ pathname: "/caja", hasUser: true, deviceOrgId, kitchenAccess: false })).toBeNull();
    }
  });

  it("/cocina sin sesión: a la pantalla de PIN en un equipo vinculado, a /login si no", () => {
    expect(route("/cocina", false, true)).toBe("/caja/unlock");
    expect(route("/cocina", false, false)).toBe("/login");
  });

  it("un cocinero fuera de su caja (otro negocio, sin vinculación, equipo eliminado) se cierra como cualquier empleado", () => {
    const base = { pathname: "/cocina", hasUser: true, staffAccount: true, staffOrgId: ORG_A, staffRole: "cook" };
    expect(decideRoute({ ...base, deviceOrgId: ORG_B, deviceRegistered: true })).toEqual({ redirect: "/login", signOut: true });
    expect(decideRoute({ ...base, deviceOrgId: null })).toEqual({ redirect: "/login", signOut: true });
    expect(decideRoute({ ...base, deviceOrgId: ORG_A, deviceRegistered: false })).toEqual({ redirect: "/login", signOut: true });
  });

  it("error de lectura del puesto o del equipo (factsUnavailable): no se cierra la sesión, se responde 'no disponible'", () => {
    for (const pathname of ["/cocina", "/caja", "/login", "/caja/unlock", "/dashboard"]) {
      for (const staffRole of [null, undefined, "cook", "cashier"]) {
        const d = decideRoute({
          pathname,
          hasUser: true,
          deviceOrgId: ORG_A,
          staffAccount: true,
          staffOrgId: ORG_A,
          deviceRegistered: undefined,
          staffRole,
          factsUnavailable: true,
        });
        expect(d, `${pathname} ${staffRole}`).toEqual({ unavailable: true });
      }
    }
  });

  it("factsUnavailable no salva a una cuenta de empleado fuera de su caja (eso no depende de leer la base)", () => {
    const base = { pathname: "/cocina", hasUser: true, staffAccount: true, staffOrgId: ORG_A, factsUnavailable: true };
    expect(decideRoute({ ...base, deviceOrgId: ORG_B })).toEqual({ redirect: "/login", signOut: true });
    expect(decideRoute({ ...base, deviceOrgId: null })).toEqual({ redirect: "/login", signOut: true });
  });

  it("sin error de lectura y sin membresía activa confirmada (staffRole null): se cierra como antes", () => {
    expect(pinUser("/cocina", null)).toEqual({ redirect: "/login", signOut: true });
  });

  it("salida del cocinero: tras bloquear (sin sesión) llega a la pantalla de PIN y al login del equipo", () => {
    // `lockAction` cierra la sesión y manda a /caja/unlock: sin sesión nadie lo devuelve a /cocina.
    for (const pathname of ["/caja/unlock", "/login", "/register"]) {
      expect(decideRoute({ pathname, hasUser: false, deviceOrgId: ORG_A }), pathname).toBeNull();
    }
    // Cualquier otra ruta, a la pantalla de PIN (ahí entra otro empleado; el dueño, por /login).
    for (const pathname of ["/cocina", "/caja", "/dashboard"]) {
      expect(decideRoute({ pathname, hasUser: false, deviceOrgId: ORG_A }), pathname).toEqual({
        redirect: "/caja/unlock",
      });
    }
  });

  it("kitchenHome: cocina a /cocina, cualquier otro puesto a la caja", () => {
    expect(kitchenHome("cook")).toBe("/cocina");
    for (const role of ["cashier", "waiter", "manager", "owner", null, undefined, "x"]) {
      expect(kitchenHome(role as string | null), String(role)).toBe("/caja");
    }
  });
});

describe("secciones solo para cuentas con correo (/reportes e /inventario)", () => {
  /** Sesión de empleado con PIN en la caja de su negocio. */
  const pinUser = (pathname: string, staffRole: string) =>
    decideRoute({
      pathname,
      hasUser: true,
      deviceOrgId: ORG_A,
      staffAccount: true,
      staffOrgId: ORG_A,
      deviceRegistered: true,
      staffRole,
    });
  const PATHS = ["/inventario", "/inventario/insumos", "/inventario/recetas", "/inventario/costos", "/inventario/costos/algo"];

  it("cajero y mesero con PIN que intentan /inventario vuelven a la caja, sin cerrar la sesión", () => {
    for (const role of ["cashier", "waiter"]) {
      for (const path of PATHS) expect(pinUser(path, role), `${role} ${path}`).toEqual({ redirect: "/caja" });
    }
  });

  it("el cocinero con PIN que intenta /inventario va a /cocina, como con cualquier otra ruta", () => {
    for (const path of PATHS) expect(pinUser(path, "cook"), path).toEqual({ redirect: "/cocina" });
  });

  it("a /inventario lo tratan igual que a /reportes", () => {
    for (const role of ["cashier", "waiter", "cook"]) {
      expect(pinUser("/inventario/costos", role), role).toEqual(pinUser("/reportes", role));
    }
  });

  it("una cuenta con correo (dueño, gerente) pasa, con o sin caja vinculada", () => {
    for (const linked of [true, false]) {
      for (const path of PATHS) expect(route(path, true, linked), `${path} ${linked}`).toBeNull();
    }
  });

  it("sin sesión: a la pantalla de PIN en un equipo vinculado, a /login si no", () => {
    for (const path of PATHS) {
      expect(route(path, false, true), path).toBe("/caja/unlock");
      expect(route(path, false, false), path).toBe("/login");
    }
  });

  it("una ruta que solo empieza parecido no es /inventario", () => {
    for (const path of ["/inventarios", "/inventarioX/costos"]) {
      expect(pinUser(path, "cashier"), path).toBeNull();
    }
  });

  it("una cuenta de empleado fuera de su caja se cierra también en /inventario (antes que nada)", () => {
    expect(
      decideRoute({ pathname: "/inventario", hasUser: true, deviceOrgId: ORG_B, staffAccount: true, staffOrgId: ORG_A }),
    ).toEqual({ redirect: "/login", signOut: true });
  });
});
