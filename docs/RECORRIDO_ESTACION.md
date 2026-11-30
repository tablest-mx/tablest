# Recorrido de la estación de impresión (Etapa 1)

Fecha: 2026-11-30 · Rama `impresion-estaciones` (sin fusionar) · Diseño
`docs/superpowers/specs/2026-11-30-impresion-por-estaciones-design.md` · Plan
`docs/superpowers/plans/2026-11-30-impresion-estaciones-etapa-1.md` · Guía `docs/IMPRESION_CAJA.md`
(sección "Estación de impresión").

> **La impresora física NO se probó.** Todo se hizo en el navegador de desarrollo contra la base
> LOCAL, sin `--kiosk-printing` ni impresora de 80 mm. Lo que se comprobó es la cola, el reclamo, los
> estados y los avisos; que el papel salga bien sigue pendiente (lista al final de la guía).

## Qué se hizo
- Migración **0057**: `print_stations` (estación "Cocina" por omisión en cada sucursal), `print_jobs`
  (cola con reclamo atómico, 3 intentos, plazo de reclamo), `print_failures`; disparador al enviar a cocina
  que nunca frena la venta.
- Pantalla **`/estacion`**: reclama de uno en uno, imprime en la cola local, avisa impreso/falló, late cada
  15 s (en línea = señal de menos de 45 s) y se pausa si la pestaña está oculta.
- En la cuenta, por ronda: **En cola / Estación sin conexión / Imprimiendo / Impreso / Falló + Reintentar**,
  actualizado cada 5 s; Reimprimir comanda crea un trabajo nuevo.
- **Imprimir cuenta e Imprimir recibo solo con `payment.take`** (botones y rutas `/imprimir/cuenta|recibo`).

## Cómo repetirlo (solo local)
1. `npx supabase start`, `.env.local` con llaves locales, `npm run dev`. Dos orígenes distintos para tener
   dos sesiones a la vez: `http://localhost:3000` (caja/estación) y `http://127.0.0.1:3000` (mesero).
   Next en desarrollo bloquea los recursos de `127.0.0.1` salvo que se agregue **temporalmente**
   `allowedDevOrigins: ["127.0.0.1"]` en `next.config.ts` (revertirlo; no se commitea).
2. En cada origen: entrar como dueño (`docs/USUARIOS_DE_PRUEBA.md`), **Vincular esta computadora**, y entrar
   con PIN: cajero en `localhost`, mesero en `127.0.0.1` (PIN 11111/22222 en seeds nuevos; una base
   sembrada antes sigue con 1111/2222).
3. Cajero: abrir `/estacion` (debe decir **En línea**). Mesero: abrir una mesa, agregar un producto y
   **Enviar a cocina**.
4. Ver que el trabajo llega (`print_jobs`: pending → printing → printed) y la estación muestra "Impresas: 1".
5. Cerrar la pestaña de la estación, enviar otra ronda y esperar ~50 s: la cuenta del mesero dice
   **Estación sin conexión**. Reabrir `/estacion`: la ronda se imprime sola (intento 2).
6. Forzar fallo: `update print_jobs set status='failed', attempts=3, last_error='simulado' where …` en la
   base local; la cuenta muestra **Falló · Reintentar**; pulsarlo la regresa a pending y la estación la imprime.
7. Mesero: la cuenta no muestra "Imprimir cuenta"; `/imprimir/cuenta/<id>?vista=1` y `/imprimir/recibo/<id>`
   dicen "No tienes permiso para esto". Cajero: el botón existe y la vista previa se ve.

## Resultados (2026-11-30)
| Comprobación | Resultado |
|---|---|
| Comanda del mesero llega a la estación y pasa a impreso | PASS |
| Cuenta del mesero muestra el estado (En cola, Imprimiendo, Impreso) | PASS |
| Estación cerrada: "Estación sin conexión" a los ~60 s del envío | PASS |
| Al reabrir `/estacion` se imprime lo pendiente (intento 2), sin duplicado | PASS |
| Fallo forzado: "Falló" + Reintentar, vuelve a pending y se imprime | PASS |
| Mesero sin "Imprimir cuenta" y sin acceso a `/imprimir/cuenta` ni `/recibo` | PASS |
| Cajero con "Imprimir cuenta" y vista previa | PASS |
| 375 px (cuenta del mesero con los tres estados) y escritorio (estación) | PASS |
| Consola sin errores propios | PASS |
| Impresión física con impresora térmica de 80 mm y `--kiosk-printing` | **NO PROBADO** |

## Hallazgos y límites
- Con el panel del navegador oculto (la app de escritorio sin verse) el reloj de la pestaña se detiene: la
  comanda queda en "Imprimiendo" hasta que el plazo vence y otro intento la toma (visto una vez, ronda 1
  tardó ~60 s). Es un efecto del navegador de pruebas; en la caja la ventana de la estación debe estar
  visible (así lo dice la guía).
- La vista de la cuenta en teléfono muestra el estado y **Reintentar** en la pestaña "Cuenta", no en
  "Productos".
- La impresión de la estación se mandó al marco local sin ventana en el navegador de pruebas; en un Chrome
  normal sin `--kiosk-printing` pediría confirmar cada comanda.
- Etapa 2 (varias estaciones, ruteo por producto, administración) queda fuera.
