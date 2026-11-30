# Usuarios de prueba (solo desarrollo local)

> **ADVERTENCIA: SOLO PARA DESARROLLO.** Estos usuarios, correos, contraseñas y PIN son de ejemplo, están
> escritos en el repositorio (`scripts/seed/`) y por eso son públicos. Existen **únicamente** en la base
> de Supabase **local** que llena `npm run seed:marykekas` (el script se niega a correr contra otra URL).
> **Nunca deben existir en producción ni en un proyecto de Supabase en la nube.** Si ves alguno de ellos
> fuera de tu máquina, bórralo y cambia las credenciales del negocio.

Negocio de prueba: **Mary Kekas (prueba)**, sucursal **Matriz**, con catálogo, 7 mesas y propinas
(Servicio 60 %, Cocina 30 %, Caja 10 %).

## Usuarios

| Persona | Rol | Cómo entra | Credencial de prueba |
|---|---|---|---|
| Mary Kekas (dueña de prueba) | Dueño | `/login` con correo y contraseña | `owner@marykekas.test` / `marykekas-prueba-local-1` |
| Gerente Uno | Gerente | `/login` con correo y contraseña | `manager@marykekas.test` / `marykekas-gerente-local-1` |
| Cajero Uno | Cajero | PIN en la computadora vinculada | PIN `11111` |
| Mesero Uno | Mesero | PIN en la computadora vinculada | PIN `22222` |
| Cocinero Uno | Cocina (`cook`) | PIN en la computadora vinculada | PIN `33333` |

Otros PIN de prueba del mismo seed (no sirven para entrar):

- **PIN de autorización** (6 dígitos; firma descuentos, anulaciones y reembolsos): dueño `123456`, gerente `654321`.
- **PIN de checada** (reloj checador, `/checador`; distinto del PIN de caja): Ana `4321` (sin cuenta en el
  sistema, puesto Cocina) y Cajero Uno `5111`.

Los PIN de entrada nuevos son de 5 o 6 dígitos (migración 0056). Si sembraste el negocio antes de esa migración,
sus empleados conservan `1111`, `2222` y `3333`: los PIN de 4 dígitos que ya existen siguen entrando (el seed no
toca a quien ya existe). Tras 5 fallos el PIN se bloquea 5 minutos; los bloqueos siguientes en 24 h duran 15 min,
1 h y 24 h (el dueño lo levanta restableciendo el PIN en Empleados).

Los valores del dueño y del gerente salen de `scripts/seed/seed.env.example` (si no defines nada, el script
usa esos mismos). Los PIN salen de `scripts/seed/marykekas.data.ts`.

## Qué puede ver y hacer cada uno

| Rol | Pantallas | Puede | No puede |
|---|---|---|---|
| **Dueño** | Todo el inicio: Reportes de ventas, Empleados, Equipo, Caja, Pantalla de cocina, Catálogo, Vincular caja, Dispositivos, Mi negocio, Impresión, Cocina (impresora o tablet), Permisos, Propinas, Mi PIN de autorización | Todo, incluidos los ajustes del negocio y las propinas | Nada queda fuera |
| **Gerente** | Igual que el dueño, sin **Propinas** | Administrar empleados, catálogo, equipo, dispositivos, impresión, cocina y nombre y logo; firmar descuentos y reembolsos con su PIN de autorización | Configurar propinas (permiso `settings.manage`, solo del dueño) |
| **Cajero** | `/caja`: mesas, cuentas, ventas y turno | Abrir y cerrar turno, abrir cuentas, enviar a cocina, cobrar | Catálogo, empleados, ajustes, pantalla de cocina |
| **Mesero** | `/caja`: mesas y cuentas | Abrir cuentas, agregar productos, enviar a cocina | Cobrar, abrir turno, catálogo, ajustes |
| **Cocinero** | Solo `/cocina` (cualquier otra dirección lo regresa ahí) | Ver las rondas y pasarlas a En preparación y Lista | Ver precios, cobrar, catálogo, ajustes |

Dueño y gerente entran con correo y pueden usar el inicio (`/dashboard`) desde cualquier computadora.
Cajero, mesero y cocinero no tienen correo: **solo** entran con PIN y **solo** en una computadora vinculada.

## Preparar el entorno

1. Enciende Docker y la base local (`npx supabase start`) y revisa que `.env.local` tenga las llaves locales
   y `PIN_PEPPER`.
2. Carga los datos de prueba (se puede correr las veces que quieras; no duplica nada):

   ```bash
   set -a; . scripts/seed/seed.env.example; . ./.env.local; set +a
   npm run seed:marykekas
   ```

   Volver a correrlo revierte las ediciones manuales a los productos sembrados (ver los avisos al inicio de
   `scripts/seed/seed.env.example`). Para empezar de cero: `npx supabase db reset` y vuelve a sembrar.
3. Arranca la aplicación con `npm run dev` y abre `http://localhost:3000`.

## Vincular la computadora y entrar con PIN

1. Entra a `/login` como **dueño** (`owner@marykekas.test`). Aparece el inicio.
2. Abre **Vincular esta computadora como caja** (`/caja/link`), elige la sucursal **Matriz**, escribe un
   nombre (por ejemplo "Caja 1") y pulsa **Vincular y cerrar mi sesión**.
3. La computadora queda en la pantalla de PIN (`/caja/unlock`). Elige el nombre y teclea el PIN:
   cajero `11111`, mesero `22222` o cocinero `33333`.
4. Para cambiar de persona cierra la sesión (**Cerrar sesión**; en la pantalla de cocina el botón es **Bloquear**).
   Si no tocas la pantalla, la caja se bloquea sola a los 2 minutos y vuelve al PIN. Dueño y gerente entran con su
   correo desde esa misma pantalla.
5. Para deshacerlo: entra como dueño y usa **Desvincular esta computadora** en `/caja/link`, o elimina el equipo
   en **Dispositivos** (`/dispositivos`).

Si cambias de navegador o borras cookies, hay que volver a vincular.

## Probar la impresión

Guía completa: [`IMPRESION_CAJA.md`](IMPRESION_CAJA.md).

1. Como dueño o gerente abre **Impresión de tickets** (`/settings/impresion`): elige 58 u 80 mm, escribe
   encabezado y pie, **Guardar** y mira la vista previa. Si el negocio tiene nombre comercial (ver
   personalización), ese nombre manda sobre el encabezado.
2. Para ver el ticket **sin imprimir**, agrega `?vista=1` a su dirección:
   - Prueba: `/imprimir/prueba?org=<id del negocio>&vista=1` (el id sale de la dirección de cualquier enlace del
     inicio, por ejemplo `/staff?org=<id>`).
   - Cuenta y recibo: `/imprimir/cuenta/<id de la cuenta>?vista=1` y `/imprimir/recibo/<id>?vista=1`.
   - Comanda: `/imprimir/comanda/<id>/<ronda>?vista=1`.
3. Se ve al ancho exacto del papel con el rótulo "Vista previa — no se imprime"; el botón **Imprimir** manda el
   ticket a la impresora real. Para imprimir sin diálogo hay que abrir Chrome con `--kiosk-printing` (ver la guía).

## Probar la cocina (modalidad Tablet)

Guía completa: [`COCINA.md`](COCINA.md). Por defecto el seed deja la cocina en **Impresora** (la comanda se
imprime y no hay pantalla de cocina).

1. Como dueño o gerente abre **Cocina: impresora o tablet** (`/settings/cocina`), elige **Tablet** y **Guardar**.
2. Vincula la computadora (arriba) y entra como **mesero** (`22222`) o **cajero** (`11111`): abre una mesa, agrega
   productos y **Enviar a cocina**. La comanda ya no se imprime sola.
3. Cierra la sesión y entra como **cocinero** (`33333`): llega directo a `/cocina`. La ronda aparece como tarjeta; pulsa
   **Empezar** y luego **Lista**. El mesero y la caja ven el estado de la ronda en la cuenta.
4. Para volver a probar con impresora, regresa a `/settings/cocina` y elige **Impresora**.

También puedes ver `/cocina` como dueño o gerente (enlace **Pantalla de cocina** en el inicio) sin vincular nada.

## Probar la personalización (nombre y logo)

1. Como dueño o gerente abre **Mi negocio: nombre y logo** (`/settings/negocio`).
2. Escribe un **nombre comercial** (si lo dejas vacío se usa "Mary Kekas (prueba)") y sube un **logo** (PNG, JPG,
   WebP o SVG de hasta 2 MB; se genera una versión a color y otra monocroma para el ticket). **Guardar**.
3. Revisa dónde se ve: título de la pestaña, tablero (`/dashboard`), encabezado de la caja (`/caja`) y de la
   pantalla de PIN (`/caja/unlock`), y el encabezado de la cuenta y el recibo (la comanda no lleva nombre
   comercial ni logo). Para los tickets usa `?vista=1`.
4. Precedencia del encabezado del ticket: **nombre comercial** > encabezado de Impresión > nombre del negocio.
   Quita el nombre comercial para ver que vuelve a salir el encabezado de Impresión.

## Probar los reportes de ventas

Reglas completas: [`REPORTES.md`](REPORTES.md).

1. Con los datos de prueba ya cargados (`npm run seed:marykekas`), genera ventas de demostración (SOLO local):

   ```bash
   set -a; . scripts/seed/seed.env.example; . ./.env.local; set +a
   npm run seed:demo-ventas        # 6 semanas hasta ayer
   npm run seed:demo-ventas -- 2   # opcional: otro número de semanas (1 a 26)
   ```

   No duplica días ya generados. Se detiene si hay un turno abierto en la sucursal o si la base no es local.
   Si un día falla a medias, su turno queda cerrado con la nota `demo-ventas-fallido:…` y conviene
   `npx supabase db reset` y volver a sembrar.
2. Entra a `/login` como **dueño** o **gerente** y abre **Reportes de ventas** (`/reportes`). Elige Semana, Mes o
   Rango; en la semana o el mes en curso la comparación es contra el mismo tramo del periodo anterior.
3. Al final están los cinco CSV del periodo que estás viendo (cuentas, días, productos, formas de pago, reembolsos).
4. Cajero, mesero y cocinero (PIN) **no** ven reportes, y `reports.view` no se les puede dar en Permisos.
