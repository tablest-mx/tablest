-- Seguridad (auditoría, hallazgo M2): la lectura directa de ventas y caja pasa de "ser miembro
-- del negocio" (`auth_org_ids()`) a "tener el permiso que usa la pantalla" (`has_permission`).
--
-- Antes, cualquier cuenta del negocio (también el cocinero o el mesero con PIN, con su propio
-- token y la clave pública) podía leer por PostgREST todos los pagos, reembolsos, cortes y
-- movimientos de efectivo, aunque la aplicación no le muestre esas pantallas.
--
-- Solo cambian las políticas SELECT. Las escrituras siguen yendo por funciones `security
-- definer` que ya exigen su permiso, y esas funciones (p. ej. `kitchen_board`, `sales_report`,
-- `shift_summary`) no dependen de estas políticas.
--
-- Qué lee la aplicación con la sesión de quien entra (y con qué permiso la deja entrar):
--   * `/caja`, `/caja/turno`, `/caja/cuenta/[id]`, comanda (`order.manage`):
--       orders, order_items, order_item_modifiers, order_adjustments; el turno ABIERTO de la
--       sucursal con sus movimientos (`getOpenShift`) y el estado del turno de la cuenta.
--   * `/caja/cuenta/[id]/cobrar`, `/caja/ventas`, `/caja/venta/[id]`, recibo (`payment.take`):
--       lo anterior más payments y refunds (`getSale`, `listShiftSales`, `findSaleByFolio`).
--   * Tablero del dueño (`reports.view`): cuentas abiertas de hoy (orders).
--   * Inventario, conteos (`inventory.view`): líneas anuladas (order_items).
--   * Cocina (`kitchen.manage`): nada directo; el tablero sale de `kitchen_board`.
--   * folio_counters y shift_tip_shares no se leen directo: quedan para cobro/corte y reportes.
--
-- Resultado por puesto con los permisos de fábrica (0042):
--   dueño, gerente: todo.  cajero (order.manage, payment.take, shift.manage): todo lo de caja.
--   mesero (order.manage): cuentas y líneas; del turno solo el abierto y sus movimientos.
--   cocinero (kitchen.manage): ninguna fila de estas tablas.
-- Como `has_permission` lee `role_permissions`, si el dueño le da o quita un permiso a un
-- puesto, lo que ese puesto lee cambia igual que lo que puede hacer.
--
-- B6 (aislamiento por sucursal) NO se aplica aquí, a propósito:
--   Las membresías son de todo el negocio (no hay `membership_branches`) y la sucursal de una
--   sesión con PIN solo vive en la cookie firmada del equipo (`caja_device`), no en el JWT ni
--   en ninguna tabla atada a la sesión (`auth.sessions` no guarda equipo ni sucursal). Filtrar
--   por "la sucursal del turno o del equipo" en SQL exigiría inventar ese vínculo (p. ej.
--   guardar `session_id → device/branch` al entrar con PIN y leerlo de `auth.jwt() ->>
--   'session_id'`), que es un modelo nuevo con su propio ciclo de vida (equipo borrado, sesión
--   vencida, dueño con correo sin equipo). Hoy hay una sola sucursal por negocio y la
--   aplicación ya filtra por `branch_id` en cada lectura. Queda como seguimiento explícito
--   antes de la Fase 3 (multi-sucursal): ver `docs/PRE_PRODUCCION.md` "Multi-sucursal".

-- ---------------------------------------------------------------------------
-- Cuentas y sus líneas: quien toma cuentas, quien cobra, reportes; las líneas además
-- inventario (conteos: reverso de líneas anuladas).
-- ---------------------------------------------------------------------------

drop policy orders_select on public.orders;
create policy orders_select on public.orders
  for select to authenticated
  using (
    (select public.has_permission(org_id, 'order.manage'))
    or (select public.has_permission(org_id, 'payment.take'))
    or (select public.has_permission(org_id, 'reports.view'))
  );

drop policy order_items_select on public.order_items;
create policy order_items_select on public.order_items
  for select to authenticated
  using (
    (select public.has_permission(org_id, 'order.manage'))
    or (select public.has_permission(org_id, 'payment.take'))
    or (select public.has_permission(org_id, 'reports.view'))
    or (select public.has_permission(org_id, 'inventory.view'))
  );

drop policy order_item_modifiers_select on public.order_item_modifiers;
create policy order_item_modifiers_select on public.order_item_modifiers
  for select to authenticated
  using (
    (select public.has_permission(org_id, 'order.manage'))
    or (select public.has_permission(org_id, 'payment.take'))
    or (select public.has_permission(org_id, 'reports.view'))
  );

-- Descuentos y promociones aplicados a la cuenta (los muestra la cuenta y el cobro).
drop policy order_adjustments_select on public.order_adjustments;
create policy order_adjustments_select on public.order_adjustments
  for select to authenticated
  using (
    (select public.has_permission(org_id, 'order.manage'))
    or (select public.has_permission(org_id, 'payment.take'))
    or (select public.has_permission(org_id, 'reports.view'))
  );

-- ---------------------------------------------------------------------------
-- Dinero cobrado y devuelto: quien cobra, quien reembolsa, reportes. Ni mesero ni cocina.
-- ---------------------------------------------------------------------------

drop policy payments_select on public.payments;
create policy payments_select on public.payments
  for select to authenticated
  using (
    (select public.has_permission(org_id, 'payment.take'))
    or (select public.has_permission(org_id, 'sale.refund'))
    or (select public.has_permission(org_id, 'reports.view'))
  );

drop policy refunds_select on public.refunds;
create policy refunds_select on public.refunds
  for select to authenticated
  using (
    (select public.has_permission(org_id, 'payment.take'))
    or (select public.has_permission(org_id, 'sale.refund'))
    or (select public.has_permission(org_id, 'reports.view'))
  );

drop policy folio_counters_select on public.folio_counters;
create policy folio_counters_select on public.folio_counters
  for select to authenticated
  using (
    (select public.has_permission(org_id, 'payment.take'))
    or (select public.has_permission(org_id, 'reports.view'))
  );

-- ---------------------------------------------------------------------------
-- Turnos y efectivo. Quien cobra o administra turnos los ve todos (cobrar mira el estado del
-- turno; el corte, los movimientos). Con solo `order.manage` (mesero) se ve el turno ABIERTO
-- y sus movimientos: es lo que muestra `/caja/turno`, que se abre con `order.manage`. Los
-- turnos cerrados (efectivo esperado, contado, diferencias) no.
-- ---------------------------------------------------------------------------

drop policy shifts_select on public.shifts;
create policy shifts_select on public.shifts
  for select to authenticated
  using (
    (select public.has_permission(org_id, 'shift.manage'))
    or (select public.has_permission(org_id, 'payment.take'))
    or (select public.has_permission(org_id, 'reports.view'))
    or (status = 'open' and (select public.has_permission(org_id, 'order.manage')))
  );

drop policy cash_movements_select on public.cash_movements;
create policy cash_movements_select on public.cash_movements
  for select to authenticated
  using (
    (select public.has_permission(org_id, 'shift.manage'))
    or (select public.has_permission(org_id, 'payment.take'))
    or (select public.has_permission(org_id, 'reports.view'))
    or (
      (select public.has_permission(org_id, 'order.manage'))
      and exists (
        select 1
          from public.shifts s
         where s.org_id = cash_movements.org_id
           and s.id = cash_movements.shift_id
           and s.status = 'open'
      )
    )
  );

-- Reparto de propinas congelado al cerrar: quien cierra turnos y reportes.
drop policy shift_tip_shares_select on public.shift_tip_shares;
create policy shift_tip_shares_select on public.shift_tip_shares
  for select to authenticated
  using (
    (select public.has_permission(org_id, 'shift.manage'))
    or (select public.has_permission(org_id, 'reports.view'))
  );
