import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { loadLocalEnv } from "./helpers/local-env";

/**
 * Cerrado por defecto (migración 0002) y sin concesiones inesperadas.
 * Son comprobaciones de catálogo con conexión de administrador.
 */

const env = loadLocalEnv();

/**
 * Funciones de `public` que `authenticated` puede ejecutar. Lista cerrada a
 * propósito: exponer una función nueva por la API exige agregarla aquí.
 * `is_org_owner` está porque las políticas de `memberships` la invocan con el rol
 * del usuario de la sesión; sin `execute` esas políticas fallarían.
 */
const AUTHENTICATED_FUNCTIONS = [
  "add_cash_movement",
  "add_item",
  "apply_discount",
  "attendance_between",
  "auth_org_ids",
  "cancel_order",
  "clock_correct",
  "clock_photo_forget",
  "close_shift",
  // Clientes (0058): las políticas de las tablas de clientes y sellos la invocan con el rol de la
  // sesión (customer.manage y cuenta con correo); solo dice algo de la propia sesión.
  "customer_access",
  // Clientes en caja (0058): búsqueda y alta con límite por membresía, vínculo a la cuenta
  // abierta y estado de lealtad; exigen order.manage (el estado, también payment.take) y
  // sucursal del negocio dentro de cada función.
  // Administración de clientes (0058): lista, ficha y edición exigen customer_access
  // (customer.manage + cuenta con correo) dentro de cada función.
  "customer_detail",
  "customer_list",
  "customer_lookup",
  "customer_register",
  "customer_update",
  "get_shift_summary",
  "has_permission",
  // Inventario (0053): las políticas de las tablas de costeo la invocan con el rol de la sesión
  // (inventory.view/manage y cuenta con correo); solo dice algo de la propia sesión.
  "inventory_access",
  // Cotización de precio (0053): exige inventory.manage, cuenta con correo y sucursal del negocio.
  "inventory_quote_price",
  // Existencias (0054): compra, merma, conteo, reverso, interruptor y niveles exigen
  // inventory.manage; existencias y bajo mínimo, inventory.view. Cuenta con correo y sucursal
  // del negocio, dentro de cada función.
  "inventory_low_stock",
  "inventory_record_count",
  "inventory_record_purchase",
  "inventory_record_waste",
  "inventory_reverse_item",
  "inventory_set_consume",
  "inventory_set_levels",
  "inventory_stock",
  // Menú del shell (0052): puesto y permisos de quien llama en cada uno de SUS negocios.
  "nav_context",
  // La política de `devices` (0037) la invoca con el rol de la sesión.
  "is_device_manager",
  "is_org_owner",
  // Tablero de cocina (0043): exige kitchen.manage y que la sucursal sea del negocio.
  "kitchen_board",
  "list_present",
  // Sellos (0058): ajuste (order.manage o customer_access, y loyalty.adjust o comprobante de
  // gerente), sellos de una venta (payment.take) y reconciliación (customer_access).
  "loyalty_adjust",
  "loyalty_order_state",
  // Programa de sellos (0058): customer_access dentro de la función.
  "loyalty_program_save",
  "loyalty_reconcile",
  "loyalty_sale_stamps",
  "open_order",
  "open_shift",
  "pay_order",
  // Impresión por estaciones (0057): latido, reclamo, listo/falló/reintento, estado y
  // reimpresión exigen order.manage o payment.take (reimpresión, order.manage); administrar
  // estaciones, settings.manage. Sucursal del negocio dentro de cada función.
  "print_claim",
  "print_done",
  "print_failed",
  "print_order_status",
  "print_reprint_round",
  "print_retry",
  "print_station_heartbeat",
  "print_station_save",
  // Canje de sellos (0059): order.manage y reward.redeem o comprobante de gerente; quitarlo,
  // solo order.manage. Sucursal del negocio dentro de cada función.
  "redeem_reward",
  "refund_order",
  "register_org",
  "remove_discount",
  "remove_item",
  "remove_promotion",
  "remove_reward",
  // Reportes de ventas (0048): solo leen; exigen reports.view y que la sucursal sea del negocio.
  "sales_orders_page",
  "sales_report",
  "schedule_copy_week",
  "schedule_set_slot",
  "send_to_kitchen",
  "set_attendance_settings",
  // Perfil del negocio (0046): solo dueño o gerente con correo, dentro de la función.
  "set_business_profile",
  // Modalidad de cocina (0041): solo dueño o gerente con correo, dentro de la función.
  "set_kitchen_mode",
  // Estados de cocina (0043, atada a la sucursal en 0044): exige kitchen.manage y que la
  // sucursal sea del negocio; versión y transiciones dentro.
  "set_kitchen_round_status",
  "set_member_tip_area",
  "set_order_customer",
  "set_order_customer_link",
  "set_print_config",
  "set_tip_config",
  "shift_clocked_members",
  "staff_set_active",
  "staff_set_pin",
  "staff_upsert",
  "update_item",
  "void_item",
];

const CLIENT_ROLES = ["anon", "authenticated"];

/**
 * Tablas de `public` que NO son de un negocio y por eso no llevan `org_id`.
 * Toda otra tabla debe tener columna `org_id`: así la batería de aislamiento
 * (tests/db/isolation.test.ts) la descubre y la ataca. Una tabla ligada a un
 * negocio solo de forma indirecta (por `branch_id`, `order_id`...) quedaría fuera
 * de la batería; esta lista obliga a que lleve `org_id` o a declararla global aquí.
 *   - orgs: es el negocio mismo; su columna de negocio es `id` (la batería la cubre).
 *   - permissions: catálogo global de solo lectura.
 */
const GLOBAL_TABLES = ["orgs", "permissions"];

/**
 * Vistas de `public` a las que un rol de cliente puede tener algún privilegio.
 * Vacía a propósito. Una vista corre por omisión con los permisos de su dueño y
 * se salta el RLS de las tablas que lee; para exponer una hay que crearla con
 * `security_invoker = true`, agregarla aquí y cubrirla en la batería de aislamiento.
 * Una vista materializada no puede exponerse nunca (no admite security_invoker ni RLS).
 */
const CLIENT_VIEWS: string[] = [];

let db: Client;

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
});

afterAll(async () => {
  await db?.end();
});

describe("privilegios por defecto: todo objeto nuevo de public nace cerrado", () => {
  it("las migraciones corren con el rol al que se le cambiaron los privilegios por defecto", async () => {
    const { rows } = await db.query<{ current_user: string }>("select current_user");
    expect(rows[0].current_user).toBe("postgres");
  });

  it("una tabla, una secuencia y una función recién creadas no conceden nada a anon ni authenticated", async () => {
    await db.query("begin");
    try {
      await db.query(
        "create table public.zz_probe_default_privs (id bigint generated always as identity primary key, note text)",
      );
      await db.query("create sequence public.zz_probe_default_privs_seq");
      await db.query(
        "create function public.zz_probe_default_privs_fn() returns integer language sql as 'select 1'",
      );
      for (const role of CLIENT_ROLES) {
        const { rows } = await db.query(
          `select has_table_privilege($1, 'public.zz_probe_default_privs',
                    'select, insert, update, delete, truncate, references, trigger') as "table",
                  has_any_column_privilege($1, 'public.zz_probe_default_privs',
                    'select, insert, update, references') as columns,
                  has_sequence_privilege($1, 'public.zz_probe_default_privs_seq',
                    'usage, select, update') as sequence,
                  has_sequence_privilege($1, 'public.zz_probe_default_privs_id_seq',
                    'usage, select, update') as identity_sequence,
                  has_function_privilege($1, 'public.zz_probe_default_privs_fn()', 'execute') as function`,
          [role],
        );
        expect(rows[0], role).toEqual({
          table: false,
          columns: false,
          sequence: false,
          identity_sequence: false,
          function: false,
        });
      }
      // PUBLIC tampoco: ni siquiera el `execute` que Postgres da por defecto a toda función.
      const { rows } = await db.query<{ acl: string | null }>(
        "select proacl::text as acl from pg_proc where oid = 'public.zz_probe_default_privs_fn()'::regprocedure",
      );
      expect(rows[0].acl).not.toBeNull();
      expect(rows[0].acl).not.toMatch(/[{,]=X/);
      // El servidor sí conserva el acceso.
      const service = await db.query<{ ok: boolean }>(
        "select has_table_privilege('service_role', 'public.zz_probe_default_privs', 'select, insert, update, delete') as ok",
      );
      expect(service.rows[0].ok).toBe(true);
    } finally {
      await db.query("rollback");
    }
    const { rows } = await db.query("select to_regclass('public.zz_probe_default_privs') as t");
    expect(rows[0].t).toBeNull();
  });
});

describe("catálogo: toda tabla es de un negocio o es global declarada", () => {
  it("toda tabla de public tiene columna org_id o está en la lista de tablas globales", async () => {
    const { rows } = await db.query<{ relname: string }>(
      `select c.relname
         from pg_class c
        where c.relnamespace = 'public'::regnamespace
          and c.relkind in ('r', 'p', 'f')
          and not exists (select 1 from pg_attribute a
                           where a.attrelid = c.oid and a.attname = 'org_id'
                             and a.attnum > 0 and not a.attisdropped)
        order by 1`,
    );
    expect(rows.map((r) => r.relname)).toEqual([...GLOBAL_TABLES].sort());
  });

  it("org_id es siempre uuid, obligatorio y con llave foránea a orgs", async () => {
    // Un org_id opcional o sin FK no ata la fila a un negocio real.
    const { rows } = await db.query<{ relname: string; type: string; notnull: boolean; fk: boolean }>(
      `select c.relname,
              format_type(a.atttypid, a.atttypmod) as type,
              a.attnotnull as notnull,
              exists (select 1 from pg_constraint k
                       where k.conrelid = c.oid and k.contype = 'f'
                         and k.confrelid = 'public.orgs'::regclass
                         and k.conkey = array[a.attnum]) as fk
         from pg_class c
         join pg_attribute a on a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped
        where c.relnamespace = 'public'::regnamespace
          and c.relkind in ('r', 'p')
        order by 1`,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r) => r.type !== "uuid" || !r.notnull || !r.fk)).toEqual([]);
  });
});

describe("catálogo: vistas", () => {
  it("anon y authenticated no tienen privilegios sobre ninguna vista fuera de la lista, y las de la lista son security_invoker", async () => {
    const { rows } = await db.query<{
      relname: string;
      relkind: string;
      invoker: boolean;
      anon: boolean;
      authenticated: boolean;
    }>(
      `select c.relname,
              c.relkind::text as relkind,
              coalesce(c.reloptions::text[] && array['security_invoker=true', 'security_invoker=on', 'security_invoker=1'], false) as invoker,
              (has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate, references, trigger')
                or has_any_column_privilege('anon', c.oid, 'select, insert, update, references')) as anon,
              (has_table_privilege('authenticated', c.oid, 'select, insert, update, delete, truncate, references, trigger')
                or has_any_column_privilege('authenticated', c.oid, 'select, insert, update, references')) as authenticated
         from pg_class c
        where c.relnamespace = 'public'::regnamespace
          and c.relkind in ('v', 'm')
        order by 1`,
    );
    const exposed = rows.filter((r) => r.anon || r.authenticated);
    // anon no entra ni con lista.
    expect(exposed.filter((r) => r.anon).map((r) => r.relname)).toEqual([]);
    expect(exposed.filter((r) => !CLIENT_VIEWS.includes(r.relname)).map((r) => r.relname)).toEqual([]);
    expect(
      exposed.filter((r) => r.relkind !== "v" || !r.invoker).map((r) => r.relname),
      "vista expuesta sin security_invoker = true (o materializada)",
    ).toEqual([]);
  });
});

describe("catálogo: sin concesiones inesperadas", () => {
  it("anon no tiene ningún privilegio sobre tablas, vistas ni secuencias de public", async () => {
    const { rows } = await db.query<{ relname: string }>(
      `select c.relname
         from pg_class c
        where c.relnamespace = 'public'::regnamespace
          and (
            (c.relkind in ('r', 'p', 'v', 'm', 'f')
              and (has_table_privilege('anon', c.oid,
                     'select, insert, update, delete, truncate, references, trigger')
                   or has_any_column_privilege('anon', c.oid, 'select, insert, update, references')))
            or (c.relkind = 'S' and has_sequence_privilege('anon', c.oid, 'usage, select, update'))
          )
        order by 1`,
    );
    expect(rows.map((r) => r.relname)).toEqual([]);
  });

  it("anon no puede ejecutar ninguna función de public", async () => {
    const { rows } = await db.query<{ fn: string }>(
      `select p.oid::regprocedure::text as fn
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace
          and has_function_privilege('anon', p.oid, 'execute')
        order by 1`,
    );
    expect(rows.map((r) => r.fn)).toEqual([]);
  });

  it("authenticated solo puede ejecutar las funciones de la lista cerrada", async () => {
    const { rows } = await db.query<{ proname: string }>(
      `select distinct p.proname
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace
          and has_function_privilege('authenticated', p.oid, 'execute')
        order by 1`,
    );
    expect(rows.map((r) => r.proname)).toEqual([...AUTHENTICATED_FUNCTIONS].sort());
  });

  it("reportes de ventas (0048): security definer, search_path vacío, estables y solo authenticated las ejecuta", async () => {
    const { rows } = await db.query<{
      fn: string;
      definer: boolean;
      volatility: string;
      config: string[] | null;
      anon: boolean;
      authenticated: boolean;
      public_acl: boolean;
    }>(
      `select p.oid::regprocedure::text as fn, p.prosecdef as definer, p.provolatile::text as volatility,
              p.proconfig as config,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
              coalesce(p.proacl::text ~ '[{,]=X', true) as public_acl
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace
          and p.proname in ('sales_report', 'sales_orders_page', '_sales_report_check')
        order by 1`,
    );
    expect(rows.map((r) => r.fn)).toEqual([
      "_sales_report_check(uuid,uuid,timestamp with time zone,timestamp with time zone)",
      "sales_orders_page(uuid,uuid,timestamp with time zone,timestamp with time zone,timestamp with time zone,uuid,integer)",
      "sales_report(uuid,uuid,timestamp with time zone,timestamp with time zone,text)",
    ]);
    for (const r of rows) {
      expect(r.definer, r.fn).toBe(true);
      expect(r.volatility, r.fn).toBe("s");
      expect(r.config, r.fn).toEqual(['search_path=""']);
      expect(r.anon, r.fn).toBe(false);
      expect(r.public_acl, r.fn).toBe(false);
      // La interna de validación no se expone; las dos públicas sí, solo a authenticated.
      expect(r.authenticated, r.fn).toBe(!r.fn.startsWith("_"));
    }
  });

  it("menú del shell (0052): nav_context es security definer, search_path vacío, estable y solo authenticated", async () => {
    const { rows } = await db.query<{
      fn: string;
      definer: boolean;
      volatility: string;
      config: string[] | null;
      anon: boolean;
      authenticated: boolean;
      public_acl: boolean;
    }>(
      `select p.oid::regprocedure::text as fn, p.prosecdef as definer, p.provolatile::text as volatility,
              p.proconfig as config,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
              coalesce(p.proacl::text ~ '[{,]=X', true) as public_acl
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace and p.proname = 'nav_context'`,
    );
    expect(rows.map((r) => r.fn)).toEqual(["nav_context(text[])"]);
    const r = rows[0];
    expect(r.definer).toBe(true);
    expect(r.volatility).toBe("s");
    expect(r.config).toEqual(['search_path=""']);
    expect(r.anon).toBe(false);
    expect(r.public_acl).toBe(false);
    expect(r.authenticated).toBe(true);
  });

  it("authenticated no puede truncar ni crear disparadores o referencias en ninguna tabla", async () => {
    const { rows } = await db.query<{ relname: string }>(
      `select c.relname
         from pg_class c
        where c.relnamespace = 'public'::regnamespace
          and c.relkind in ('r', 'p')
          and has_table_privilege('authenticated', c.oid, 'truncate, references, trigger')
        order by 1`,
    );
    expect(rows.map((r) => r.relname)).toEqual([]);
  });

  it("storage: las únicas políticas son de LECTURA y están en la lista cerrada (ningún cliente escribe)", async () => {
    // Una política nueva en storage abre archivos a los clientes: exige agregarla aquí y
    // cubrirla en la batería de aislamiento. 0046: miembros activos leen la carpeta de su
    // negocio en `business-logos`; los buckets `catalog` y `clock-photos` no tienen ninguna.
    const { rows } = await db.query<{ table: string; policy: string; cmd: string; roles: string }>(
      `select tablename as "table", policyname as policy, cmd, roles::text as roles
         from pg_policies
        where schemaname = 'storage'
        order by 1, 2`,
    );
    expect(rows).toEqual([
      { table: "objects", policy: "business_logos_member_read", cmd: "SELECT", roles: "{authenticated}" },
    ]);
  });

  it("storage: business-logos y clock-photos son privados", async () => {
    const { rows } = await db.query<{ id: string; public: boolean }>(
      "select id, public from storage.buckets where id in ('business-logos', 'clock-photos') order by id",
    );
    expect(rows).toEqual([
      { id: "business-logos", public: false },
      { id: "clock-photos", public: false },
    ]);
  });

  it("anon y authenticated no pueden crear objetos en el esquema public", async () => {
    for (const role of CLIENT_ROLES) {
      const { rows } = await db.query<{ ok: boolean }>(
        "select has_schema_privilege($1, 'public', 'create') as ok",
        [role],
      );
      expect(rows[0].ok, role).toBe(false);
    }
  });
});
