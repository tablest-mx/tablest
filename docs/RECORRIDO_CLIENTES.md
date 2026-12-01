# Recorrido: Clientes y sellos, Etapa 1

Rama `clientes-recompensas` (sin fusionar). Reglas y operación en `docs/CLIENTES.md`. Migración **0058**. Todo **solo local**: Supabase local (`npx supabase start`, `npx supabase db reset`), `npm run dev` (en un worktree, `npx next dev --webpack`) y los usuarios de `docs/USUARIOS_DE_PRUEBA.md`. Nunca contra el Supabase alojado ni con clientes reales (el aviso de privacidad es un borrador).

## Verificación automática (2026-11-30)

| Comprobación | Resultado |
|---|---|
| `npx supabase db reset` (0001 a 0058 desde cero) | Aplica limpia |
| Bloque de relleno de 0058 (`-- relleno:inicio` / `-- relleno:fin`) ejecutado dos veces sobre dos negocios a los que se quitaron los permisos nuevos | 14 filas la primera vez, 0 la segunda; sin duplicados (dueño y gerente las 3, cajero `reward.redeem`) |
| `npx vitest run` (incluye `tests/db` contra la base local) | 235 archivos, 6304 pruebas pasan, 186 omitidas |
| `npx tsc --noEmit` (tras `npx next typegen`) | Limpio |
| `npx eslint .` | 0 errores; 1 aviso previo ajeno (`tests/db/inventory_costing.test.ts`, `Quote` sin usar) |
| `npx next build --webpack` | Compila; rutas `/clientes`, `/clientes/[id]`, `/clientes/programa` |
| Suites del dinero sin cambios (`git diff main -- tests/db/orders_* sales_reports* kitchen_rounds* print_jobs* inventory_stock*`) | Solo la lista exacta de permisos del cajero en `sales_reports.test.ts` (+ `reward.redeem`), excepción prevista en el plan |
| Catálogo de Postgres: funciones de 0058 | Todas las que leen o escriben datos son `security definer` con `search_path=""`; `anon` no ejecuta ninguna; `authenticated` solo las 12 públicas (`customer_access`, `customer_lookup`, `customer_register`, `set_order_customer_link`, `loyalty_order_state`, `loyalty_adjust`, `loyalty_sale_stamps`, `loyalty_reconcile`, `loyalty_program_save`, `customer_list`, `customer_detail`, `customer_update`) |

## Pasos de prueba en navegador

Preparación: base local con el seed de Mary Kekas (`npm run seed:marykekas`), caja vinculada, turno abierto.

1. **Programa** (dueño con correo): Clientes → Programa de sellos. Con los valores de fábrica dice 10 y el interruptor apagado. Encender sin elegir nada en "Qué suma sellos" → error y no guarda. Elegir la categoría de kekas, 10 sellos, encender y guardar → "Programa guardado"; recargar conserva todo.
2. **Alta desde la caja** (Cajero Uno con PIN): abrir una cuenta; en "Cliente frecuente" buscar `998 123 4567` → "No hay ningún cliente con ese teléfono" → Registrar a este cliente; Registrar está deshabilitado hasta marcar "El cliente conoce el aviso de privacidad"; con nombre "Ana" → queda ligado, muestra `••••4567` y "Sellos 0/10". En ningún lugar de la caja aparece el teléfono completo.
3. **Venta**: agregar 3 kekas y un refresco; en Cobrar se ve "Cliente: Ana ••••4567 · Sellos 0/10"; cobrar. El recibo dice "Sellos: 3/10".
4. **Mismo cliente con otro formato**: nueva cuenta, buscar `+52 1 998 123 4567` (y `044 998 123 4567`) → encuentra a Ana con "Sellos 3/10". Intentar registrar `52 998 123 4567` → "Ese teléfono ya está registrado: búscalo".
5. **Mesero**: con PIN de mesero liga a Ana a una cuenta; el menú no muestra Clientes y `/clientes` responde con el aviso de acceso.
6. **Ajuste desde la caja con PIN de gerente**: en la cuenta ligada, Ajustar sellos −3, motivo "Canje" → pide PIN de gerente (muestra cliente, "Sellos: -3" y motivo) → "Sellos ajustados", saldo 0/10.
7. **Canje manual del piloto**: con Ana en 10/10 ("Premio disponible"), agregar la pieza, descuento manual con PIN de gerente por su precio, Ajustar sellos −11 "Canje" (−10 del premio y −1 porque la pieza regalada suma su propio sello al cobrar), cobrar; el recibo muestra los sellos restantes (0/10).
8. **Reembolso total**: reembolsar completa la venta del paso 3 → la ficha muestra "Revertidos −3". Un reembolso parcial de otra venta no toca sellos.
9. **Ficha** (dueño): `/clientes` lista a Ana (buscar "4567" o "an"); la ficha muestra la constancia (fecha y versión `2026-11-30`), historial (Ganados, Ajuste, Revertidos) con folio, motivo, quién y quién autorizó, y las compras cobradas. Editar el nombre y marcar "Es del personal del negocio" → insignia "Personal" en la lista y en la caja.
10. **Apagar el programa**: en una cuenta nueva sin cliente el panel no aparece; en una cuenta con cliente ligado aparece el resumen con "Programa apagado".
11. **Reconciliación** (solo con fallas): si `loyalty_failures` tiene filas, `/clientes/programa` muestra el aviso y Reconciliar las recupera; pulsarlo otra vez no duplica. (La falla se fuerza solo en las pruebas automáticas de `tests/db/loyalty_accrual.test.ts`.)
12. **Anchos**: a 375 px y en escritorio, sin desborde horizontal; consola sin errores.

## NO verificado

- **Recorrido en navegador** (pasos 1 a 12): no se hizo en esta verificación; la lógica la cubren las pruebas automáticas de base, servicio y componentes. Queda pendiente hacerlo a mano antes de fusionar.
- Impresión física del recibo con la línea de sellos (impresora térmica de Mary Kekas).
- Lector USB y tarjeta QR (Etapa 3).
- Producción y Supabase alojado: la migración 0058 **no** se ha aplicado fuera de la base local.
- Tema oscuro, 320 px y tableta.
