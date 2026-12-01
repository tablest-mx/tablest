# Recorrido: Clientes y sellos, Etapas 1 y 2

Rama `clientes-recompensas` (sin fusionar). Reglas y operación en `docs/CLIENTES.md`. Migraciones **0058** y **0059**. Todo **solo local**: Supabase local (`npx supabase start`, `npx supabase db reset`), `npm run dev` y los usuarios de `docs/USUARIOS_DE_PRUEBA.md`. Nunca contra el Supabase alojado ni con clientes reales (el aviso de privacidad es un borrador).

**Ojo en un worktree:** `npx next dev --webpack` arranca pero las pantallas salen **sin estilos** (Tailwind entra solo por el cargador de Turbopack de `next.config.ts`). Para ver la app como es, usar Turbopack (`npx next dev`) con `turbopack.root` apuntando a la carpeta que contiene `node_modules` **solo mientras se prueba**, y revertir ese cambio antes de commitear.

## Etapa 2: corrección C1/I1 de la revisión independiente (2026-12-01)

Hallazgos: **C1** (con tope y 3x$100, agregar piezas DESPUÉS del canje hacía pagar $110 en vez de $100 y además debitaba 10 sellos) e **I1** (se aceptaba un canje que no ahorraba nada, p. ej. 3 pambazos en 3x2, y se debitaban los sellos). Regla fijada: **un canje nunca hace pagar más que sin canjear, en ningún recálculo, y un canje que no ahorra estrictamente no se acepta ni debita.**

- `0059` editada en su lugar (no aplicada fuera de local). Nueva función interna `_recalc_order_sim_total` (simula sin escribir el total: líneas, canjes dados, promociones y manual, con la misma lógica de `_recalc_order`). En `_recalc_order` solo cambia el paso 1b: cada canje, en orden, se acepta solo si con él el total simulado baja **estrictamente**; si no, importe 0 (la fila no se borra) y la pieza sigue en promociones. Un canje en 0 no se debita al cobrar (ya era así) y vuelve a valer solo si la cuenta cambia y vuelve a ahorrar. Sin canjes, `_recalc_order` no llama a la simulación (diferencial contra 0026 sin cambios).
- `redeem_reward`: rechaza con `conflict` si el canje queda en 0 o el total no baja estrictamente (pieza de $0 sigue siendo `invalid`, ahora revisado antes de insertar). `loyalty_order_state.redeem.options` solo ofrece líneas cuyo canje ahorraría (misma simulación); `redeem_reward` sigue siendo la autoridad.
- Un canje "sin efecto" sigue **reservando** sus sellos y ocupando el cupo de premios (diseño: así puede volver a valer sin dejar el saldo en negativo); la cuenta lo muestra con **Quitar canje** y el texto nuevo "Canje sin efecto: … No se descuentan sellos al cobrar; quítalo para liberarlos". Texto de rechazo `rewardErrors.conflict` (es/en) menciona el caso "no bajaría el total".
- Pruebas: `loyalty_redeem.test.ts` (C1 con `add_item`, `update_item` y `remove_item`; 3 pambazos en 3x2 → conflict y sin opción; 4 pambazos sí; manual que deja la cuenta en 0 → conflict; sin débito al cobrar un canje en 0), `loyalty_recalc.test.ts` (casos a y k ahora quedan en 0; e con 2 pambazos; l = C1; m = dos canjes, solo uno ahorra) y propiedad **P9** en `loyalty_recalc_property.test.ts` (tras cada operación al azar, total con canjes ≤ total sin canjes, y < si alguno vale > 0; P6 ahora "insertar nunca sube"). `loyalty_redeem_close.test.ts` apaga las promociones (prueba sellos, no dinero).
- Verificación: `npx supabase db reset` limpio; `npx vitest run` completo 245 archivos, 6451 pruebas pasan, 186 omitidas; `PROPERTY_RUNS=1000` de `loyalty_recalc_property` pasa; `next typegen` + `tsc --noEmit` limpio; eslint 0 errores (1 aviso previo ajeno); `next build --webpack` compila. Sin recorrido nuevo en navegador.

## Etapa 2 (canje en caja): verificación automática (2026-12-01)

| Comprobación | Resultado |
|---|---|
| `npx supabase db reset` (0001 a 0059 desde cero) | Aplica limpia (59 migraciones) |
| `npx vitest run` completo (incluye `tests/db` contra la base local) | 245 archivos, 6442 pruebas pasan, 186 omitidas (las omitidas son las de siempre de `isolation.test.ts`) |
| `PROPERTY_RUNS=1000 npx vitest run tests/db/loyalty_recalc_property.test.ts` | Pasa (202 s) |
| `PROPERTY_RUNS=300 npx vitest run tests/db/loyalty_ledger_property.test.ts` | Pasa (76 s) |
| `npx next typegen` + `npx tsc --noEmit` | Limpio |
| `npx eslint --ignore-pattern ".claude/**" .` | 0 errores; 1 aviso previo ajeno (`tests/db/inventory_costing.test.ts`, `Quote` sin usar) |
| `npx next build --webpack` | Compila |
| `git diff 78e0af6 -- tests/db/orders_* tests/db/loyalty_accrual.test.ts tests/db/customers_*` | Sin cambios en `orders_*` ni `loyalty_accrual`; `customers_service.test.ts` crece con las pruebas de canje de la Tarea 7 (previsto en el plan) y `customers_caja.test.ts` con el arreglo de abajo |
| Prueba intermitente `customers_caja` ("ningún detalle de la bitácora contiene el teléfono") | **Falso positivo por azar**: buscaba `%998%` en `access_log.detail`, que guarda UUID en hexadecimal y a veces contiene "998". Ahora busca `+52` o diez dígitos seguidos que empiezan en 998 (`998[0-9]{7}`). Corrida 3 veces seguidas: 23/23 cada vez. |

## Etapa 2: recorrido en navegador (2026-12-01, solo local)

Base desde cero + `npm run seed:marykekas`, Turbopack en `localhost`, caja vinculada ("Caja T9"), turno abierto por Cajero Uno. Programa: categoría **Pambazos y Huaraches** suma y se regala, 10 sellos, **tope $60**, 1 premio por cuenta. Cliente de prueba registrado desde la caja (teléfono ficticio `998 555 0101`, nombre "Prueba") con +10 sellos por **Ajustar sellos** (PIN de Gerente Uno).

| # | Paso | Resultado visto |
|---|---|---|
| 1 | `/clientes/programa` (dueña) | El interruptor "Los sellos de la venta en curso sirven para canjear…" está **deshabilitado** con "Por ahora los sellos de la venta en curso no sirven para canjear en ella."; se ve "El cajero canjea desde la cuenta…". Guardar → "Programa guardado"; en la base: activo, 10, tope 6000, objetivos earn/reward = la categoría. **PASS** |
| 2 | Mesa 1: 3 × Pambazo Tinga de res ($70) = $210, cliente ligado con 10 sellos | La línea muestra **Canjear premio · Gratis −$60.00** (tope). "Disponibles para canjear: 10". **PASS** |
| 3 | Cajero (con `reward.redeem`) → Canjear premio | Confirma "¿Regalar 1 Pambazo? Usa 10 sellos" → Regalar → "Recompensa: Pambazo −$60.00", descuentos −$60, total **$150.00** (el tope cobra $10 de diferencia), "Disponibles para canjear: 0". **PASS** |
| 4 | Quitar cliente con canje | El botón **Quitar** del cliente queda deshabilitado con "Quita el canje para cambiar de cliente." **PASS** |
| 5 | Quitar canje | Vuelve el total a $210.00, "Disponibles para canjear: 10" y reaparece el botón. **PASS** |
| 6 | Mesero (sin `reward.redeem`) → Canjear premio | Pide "Motivo del canje" y "Un gerente debe autorizar el canje con su PIN." → Pedir autorización → el diálogo muestra pieza, importe $60.00, "Usa 10 sellos del cliente", Mesa 1, motivo e "Importe que autorizas: $60.00" → PIN de Gerente Uno → canje aplicado, total $150.00. En la base la fila `reward` tiene `authorized_by`. **PASS** |
| 7 | Mismo cliente en Mesa 2 (1 × Pambazo Quesillo $50) con el canje reservado en Mesa 1 | Mesa 2 **no ofrece** Canjear premio; "Disponibles para canjear: 0". **PASS** |
| 8 | Cobrar Mesa 1 (cajero, efectivo $150) | Folio 1. Recibo en pantalla y vista de impresión (`/imprimir/recibo/…?vista=1`): "Recompensa: Pambazo -$60.00", Importe $210, Descuento −$60, Total $150, **"Sellos: 2/10"** (10 − 10 del canje + 2 ganados: la pieza regalada no suma). Libro: `redeem −10` (con `adjustment_id` y quien autorizó) y `earn +2`. **PASS** |
| 9 | Reembolso total de la venta (PIN de gerente) | "Reembolsada"; libro `earn_reversal −2` y `redeem_reversal +10`; saldo de vuelta a 10. La ficha lo muestra como "Revertidos −2" y "Canje devuelto +10". **PASS** |
| 10 | Mesa 2: canjear con el saldo devuelto y cobrar en $0 | Canje −$50.00 (bajo el tope), total **$0.00**; Cobrar $0.00 sin pagos → Folio 2; recibo con "Recompensa: Pambazo -$50.00" y "Sellos: 0/10". **PASS** |
| 11 | `/reportes` (dueña), semana en curso | "Por empleado": Cajero Uno "Canjes: 1 · $50.00", Mesero Uno "Canjes: 1 · $60.00" (cuenta a quien canjeó, aunque no cobrara). Descuentos $110. CSV "Ventas por cuenta": columna **Recompensas** entre Promociones y Descuento manual (60.00 y 50.00). **PASS** |
| 12 | Ficha del cliente | Historial: Ajuste +10 (autorizó Gerente Uno), Canje −10 #1 (Mesero Uno · autorizó Gerente Uno), Ganados +2, Revertidos −2, Canje devuelto +10, Canje −10 #2; sellos 0/10. **PASS** |
| 13 | 375 px | Cuenta (pestañas Productos/Cuenta, recompensa y Quitar canje), cobro de $0, `/reportes` y `/clientes/programa`: `scrollWidth` = 375, sin desborde horizontal. **PASS** |
| 14 | Consola | Sin errores de la aplicación. Solo aparecieron errores de conexión del WebSocket de recarga en caliente (`/_next/hmr`) por haber reiniciado el servidor de desarrollo durante la prueba (herramienta de desarrollo, no la app). El registro del servidor no tuvo errores. |

Observaciones (no bloquean):

- Con el canje reservado, el resumen sigue diciendo "Sellos 10/10 · Premio disponible" junto a "Disponibles para canjear: 0" (el saldo aún no se descuenta hasta cobrar). Anotado en `docs/PRE_PRODUCCION.md`.
- El motivo del canje con PIN ("Premio de tarjeta") se guarda en el canje, pero el historial de la ficha no lo muestra en la columna Motivo.
- El 3x2 de pambazos aplica solo a los "tradicionales", así que la combinación canje + 3x2 no se vio en navegador con estos productos; la cubren las pruebas de base (`tests/db/loyalty_recalc.test.ts`, casos a y b). Desde la corrección C1/I1 (arriba), 3 pambazos en 3x2 ya **no** ofrecen canje (no ahorraría nada).

## Etapa 2: NO verificado

- Impresión física del recibo con la recompensa (impresora térmica de Mary Kekas); solo la vista previa `?vista=1`.
- Canje + 3x2 en la misma línea en navegador (sí en pruebas automáticas), cambio de guisado o anulación de la línea canjeada en navegador (sí en pruebas), dos cajas canjeando a la vez (sí en pruebas de concurrencia), falla cerrada del cobro (sí en pruebas).
- Intento de quitar el cliente por fuera de la pantalla (lo cubre `tests/db/loyalty_reward_schema.test.ts`; en pantalla el botón está deshabilitado).
- Pantalla en inglés, tema oscuro, 320 px y tableta.
- Staging y producción: **0058 y 0059 no están aplicadas** fuera de la base local.

---

# Etapa 1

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
7. **Canje manual del piloto** (sustituido por el canje en caja de la Etapa 2; queda solo como corrección): con Ana en 10/10 ("Premio disponible"), agregar la pieza, descuento manual con PIN de gerente por su precio, Ajustar sellos −11 "Canje" (−10 del premio y −1 porque la pieza regalada suma su propio sello al cobrar), cobrar; el recibo muestra los sellos restantes (0/10).
8. **Reembolso total**: reembolsar completa la venta del paso 3 → la ficha muestra "Revertidos −3". Un reembolso parcial de otra venta no toca sellos.
9. **Ficha** (dueño): `/clientes` lista a Ana (buscar "4567" o "an"); la ficha muestra la constancia (fecha y versión `2026-11-30`), historial (Ganados, Ajuste, Revertidos) con folio, motivo, quién y quién autorizó, y las compras cobradas. Editar el nombre y marcar "Es del personal del negocio" → insignia "Personal" en la lista y en la caja.
10. **Apagar el programa**: en una cuenta nueva sin cliente el panel no aparece; en una cuenta con cliente ligado aparece el resumen con "Programa apagado".
11. **Reconciliación** (solo con fallas): si `loyalty_failures` tiene filas, `/clientes/programa` muestra el aviso y Reconciliar las recupera; pulsarlo otra vez no duplica. (La falla se fuerza solo en las pruebas automáticas de `tests/db/loyalty_accrual.test.ts`.)
12. **Anchos**: a 375 px y en escritorio, sin desborde horizontal; consola sin errores.

## NO verificado

- **Recorrido en navegador** (pasos 1 a 12): no se hizo en esta verificación (el recorrido de la Etapa 2, arriba, sí pasó por el programa, el alta desde la caja, el ajuste con PIN de gerente, el reembolso total y la ficha; los pasos 4, 5 parcial, 9 edición, 10 y 11 siguen sin verse); la lógica la cubren las pruebas automáticas de base, servicio y componentes. Queda pendiente hacerlo a mano antes de fusionar.
- Impresión física del recibo con la línea de sellos (impresora térmica de Mary Kekas).
- Lector USB y tarjeta QR (Etapa 3).
- Producción y Supabase alojado: la migración 0058 **no** se ha aplicado fuera de la base local.
- Tema oscuro, 320 px y tableta.
