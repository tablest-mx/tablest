# Piloto con Mary Kekas

Guía para el dueño del negocio (Mary Kekas) y su proveedor (Luis, Ing. Wolf) para llevar Table St. de la computadora de desarrollo a un primer día real, y para la primera semana de uso.

Este documento **no sustituye** a `docs/PRE_PRODUCCION.md`: esa es la lista técnica completa de lo que debe resolverse antes de publicar. Aquí se ordena lo mismo en pasos de trabajo y se agregan las pruebas con equipo real y el plan de soporte. Si algo aquí parece contradecir a `PRE_PRODUCCION.md`, vale `PRE_PRODUCCION.md` y hay que corregir este documento.

> **Paso a paso del despliegue** (cuentas, GitHub → Vercel, Supabase, migraciones, variables, seed de producción, respaldos): `docs/DESPLIEGUE.md`.
>
> **Estado al escribir esto (rama `piloto`):** todo se ha probado con pruebas automáticas y en el navegador de desarrollo. **No se ha probado con la impresora real, la tableta de cocina real ni la cámara de la tableta con HTTPS.** Tampoco existe todavía un proyecto de Supabase en la nube ni un dominio. Por eso este documento tiene tantas casillas sin marcar.

Cómo leer las tablas: **Quién** es la persona que hace la prueba (Mary o su encargado, Luis, o los dos). **Éxito** es lo que debe verse para dar el punto por bueno. Si no se cumple, se anota en la sección 4.3 y no se avanza al siguiente punto sin decidir qué hacer.

---

## 1. Pruebas con equipo real (primer día)

Hacerlas **antes de abrir al público**, con el negocio cerrado o en horario flojo, con la aplicación ya publicada con HTTPS (sección 3) y con los datos reales cargados (sección 2). Orden recomendado: de arriba hacia abajo, porque cada punto depende del anterior.

### 1.1 Preparación y equipos

| ☐ | Prueba | Quién | Cómo | Criterio de éxito |
|---|---|---|---|---|
| ☐ | **Entrar como dueña desde la computadora de caja** | Mary + Luis | Abrir la dirección real (con HTTPS) en Chrome y entrar con el correo de Mary. | Se ve el inicio con todas las opciones (Empleados, Equipo, Catálogo, Dispositivos, Mi negocio, Impresión, Cocina, Permisos, Propinas). Sin avisos de certificado. |
| ☐ | **Vincular la computadora de caja con nombre** | Luis (con Mary presente) | Inicio > *Vincular esta computadora como caja*; escribir el nombre ("Caja 1") y elegir la sucursal. | Queda en *Dispositivos* con su nombre y "última vez en uso"; la computadora muestra el teclado de PIN y **no** deja una sesión de dueño abierta. |
| ☐ | **Vincular la tableta de cocina y la del checador** | Luis | Igual que arriba, con nombres como "Cocina" y "Checador". | Las tres aparecen en *Dispositivos*, cada una con su nombre. |
| ☐ | **Personal y PIN reales** | Mary (Luis ayuda) | *Empleados*: dar de alta a cada persona con su puesto y su PIN de caja (4 a 6 dígitos), y el PIN de autorización de gerentes (6 dígitos exactos). Los PIN de checada son aparte y se recomiendan de 6 dígitos. | Cada persona entra con su PIN en la caja y solo ve lo que le toca (el cajero cobra, el mesero no cobra, el cocinero solo ve `/cocina`). Un PIN equivocado se rechaza. |
| ☐ | **Nombre y logo** | Mary | *Mi negocio*: nombre comercial y logo (PNG, JPG, WebP o SVG). | El logo se ve en la pantalla de PIN y en el ticket de prueba, sin deformarse. |

### 1.2 Impresora

Guía completa: `docs/IMPRESION_CAJA.md`.

| ☐ | Prueba | Quién | Cómo | Criterio de éxito |
|---|---|---|---|---|
| ☐ | **Impresora USB como predeterminada** | Luis | Instalar el controlador del fabricante; apagar "Permitir que Windows administre la impresora predeterminada"; fijarla como predeterminada; papel de 58 u 80 mm y márgenes en 0. | Una página de prueba de Windows sale sin cortarse. |
| ☐ | **Chrome con `--kiosk-printing`** | Luis | Crear el acceso directo de Chrome con esa opción (paso 3 de `IMPRESION_CAJA.md`) y abrir **siempre** la caja desde ahí. | Al imprimir **no aparece** ninguna ventana de impresión de Chrome y la caja sigue respondiendo. |
| ☐ | **Ticket de prueba de `/settings/impresion`** | Mary + Luis | Elegir el mismo ancho que el papel (58/80 mm) y pulsar *Imprimir prueba*. | El ticket sale completo, con los bordes `<` y `>` y los números del 1 al 0 visibles, acentos y signo de pesos bien, y el logo nítido. |
| ☐ | **Comanda y cuenta** | Mary | En la caja: abrir una cuenta de prueba, *Enviar a cocina*, *Imprimir cuenta*. | Sale la comanda sin ventana, enseguida y legible; si se manda a cocina y se pasa a *Cobrar* sin esperar, salen las dos cosas en orden. |
| ☐ | **Reimprimir** | Mary | *Reimprimir comanda* desde la cuenta y recibo desde la venta. | Sale marcado **REIMPRESA** con la hora. |
| ☐ | **Si falla** | Luis | Desconectar la impresora y enviar a cocina. | La venta **no se detiene**: solo aparece "No se pudo imprimir" con *Reintentar*. |
| ☐ | **Estación de impresión (`/estacion`)** | Luis | En la PC de la caja, con el acceso directo `--kiosk-printing`, abrir `/estacion` y dejarla visible. Desde el celular de un mesero enviar una ronda (sección "Estación de impresión" de `IMPRESION_CAJA.md`). | La comanda sale sola en la térmica de 80 mm sin ventana de impresión y la cuenta del mesero dice *Impreso*. Cerrar `/estacion` y enviar otra: dice *Estación sin conexión* y al reabrirla se imprime. *Reintentar* funciona. El mesero no ve *Imprimir cuenta*. **Nunca probado con la impresora física.** |

### 1.3 Cámara del checador (HTTPS)

Guía: `docs/PRUEBA_CAMARA_HTTPS.md`. En producción la tableta usa el dominio real con HTTPS válido, así que **no** hace falta el certificado autofirmado de la guía; sirve solo si se prueba antes de publicar.

| ☐ | Prueba | Quién | Cómo | Criterio de éxito |
|---|---|---|---|---|
| ☐ | **Cámara en la tableta** | Luis | Abrir `https://<dominio>/checador` en la tableta, dar permiso de cámara y checar con un PIN de prueba de un empleado real (con su permiso). | Aparece la vista de la cámara, se toma la foto al checar y la foto aparece en *Equipo > Checadas*. |
| ☐ | **Sin permiso de cámara** | Luis | Negar el permiso y checar. | La checada **sí** se guarda, marcada "Sin foto: cámara sin permiso". |
| ☐ | **Borrar una foto** | Mary | En Checadas, *Borrar foto*. | La foto desaparece; la checada queda. |
| ☐ | **Aviso de privacidad** | Mary | Entregar por escrito a cada empleado el aviso (qué se guarda, para qué, quién la ve, cuánto se conserva). | Todos lo recibieron **antes** de usar la cámara (ver 3.7). |

### 1.4 Tableta de cocina

Guía: `docs/COCINA.md`. La modalidad (Impresora o Tablet) es **por negocio**: todas las sucursales usan la misma.

| ☐ | Prueba | Quién | Cómo | Criterio de éxito |
|---|---|---|---|---|
| ☐ | **Elegir la modalidad** | Mary | `/settings/cocina`: *Tablet* (o *Impresora* si el piloto empieza solo con papel). | Se guarda; si es Tablet, la comanda ya no se imprime sola. |
| ☐ | **Entrada del cocinero** | Luis + el cocinero | En la tableta, nombre y PIN del cocinero. | Entra directo a `/cocina`; no ve precios ni ninguna otra pantalla. |
| ☐ | **Ronda de punta a punta** | Mary + el cocinero | Enviar una ronda desde la caja. | La tarjeta aparece en la tableta en menos de 10 s (se actualiza sola cada 4 s); *Empezar* y *Lista* se reflejan en la cuenta de la caja. |
| ☐ | **Tableta encendida todo el día** | Luis | Dejarla conectada, con pantalla completa y sin que se apague la pantalla. | Tras una hora no se apaga ni pide volver a entrar. |
| ☐ | **Red inestable** | Luis | Apagar el wifi de la tableta 1 minuto y volver a encender. | Muestra "sin conexión" y se recupera sola. Anotar cuánto tardó. |
| ☐ | **Plan B de la comanda** | Mary | Cambiar a *Impresora* y mandar una ronda. | La comanda sale en papel. Mary sabe cómo hacerlo si la tableta falla. |

### 1.5 Venta, cobro y corte (con dinero real de prueba)

Hacerlas en el turno de prueba, con importes pequeños y el efectivo del cajón contado antes y después.

| ☐ | Prueba | Quién | Cómo | Criterio de éxito |
|---|---|---|---|---|
| ☐ | **Apertura de turno** | Cajero | Abrir turno con el fondo real (efectivo contado). | El turno queda abierto con ese fondo; sin turno no se puede cobrar. |
| ☐ | **Venta de punta a punta** | Mesero + cajero | Abrir mesa, agregar productos con sus opciones, enviar a cocina, cobrar en efectivo. | Total correcto (precios, opciones y promociones del día), cambio correcto, folio consecutivo, recibo impreso, mesa libre. |
| ☐ | **Cobro dividido** | Cajero | Una cuenta con dos pagos (por ejemplo efectivo + terminal con referencia), con propina. | La suma de los pagos es el total; la propina queda separada; el recibo muestra las dos formas de pago. |
| ☐ | **Descuento con autorización** | Cajero + gerente | Un descuento con el PIN de autorización del gerente. | Sin el PIN correcto no se aplica; con él, queda el motivo registrado. |
| ☐ | **Reembolso** | Cajero + gerente | Reembolsar una venta (parcial) con motivo y PIN del gerente. | El reembolso queda anotado con importe, forma de pago, motivo y quién autorizó; el corte lo muestra. |
| ☐ | **Corte de caja** | Cajero + Mary | Cerrar turno contando el efectivo. | La diferencia por forma de pago es la esperada (efectivo contado contra esperado) y el reparto de propinas suma 100 %. Mary entiende la pantalla. |
| ☐ | **Checador de punta a punta** | Un empleado real | Entrada y salida con su PIN de checada; Mary revisa *Equipo*. | Aparecen las dos checadas con la hora de Cancún; Presentes los muestra mientras están dentro. |
| ☐ | **Un negocio solo ve lo suyo** | Luis | Con otro correo de prueba (si existe un segundo negocio) intentar ver datos de Mary. | No ve nada. (Si solo existe el negocio de Mary, se omite.) |

### 1.6 Clientes y sellos (solo si 0058 y 0059 ya se aplicaron y el aviso de privacidad está revisado)

Guía completa en `docs/CLIENTES.md`. **Sin aviso revisado y cartel en caja no se registra a ningún cliente real** (`PRE_PRODUCCION.md`, Clientes). **Al escribir esto, 0058 y 0059 NO están aplicadas en producción ni en staging**: solo existen en la base local.

| ☐ | Prueba | Quién | Cómo | Criterio de éxito |
|---|---|---|---|---|
| ☐ | **Configurar el programa** | Mary | `/clientes/programa`: qué suma sellos (por ejemplo la categoría de kekas), sellos para un premio, qué se regala y tope; encender. | Se guarda y se conserva al recargar. |
| ☐ | **Alta y sellos** | Cajero | En una cuenta, buscar el teléfono del cliente, registrarlo con la casilla del aviso, cobrar. | El recibo dice "Sellos: X/N"; la ficha en `/clientes` muestra la venta. |
| ☐ | **Canje en caja** | Cajero (y mesero + gerente) | Con "Disponibles para canjear" suficiente: agregar la pieza a precio normal y pulsar **Canjear premio** en su línea → Regalar. El mesero (sin `reward.redeem`) escribe el motivo y el gerente autoriza con su PIN. Cobrar. | La cuenta y el recibo muestran "Recompensa: <pieza> −$X" (con tope, el cliente paga la diferencia); el recibo trae los sellos ya descontados; la ficha muestra "Canje" con quién y quién autorizó; *Reportes → Por empleado* muestra "Canjes". Ya **no** se hace el descuento manual con ajuste −(N+1): eso queda solo para corregir. |
| ☐ | **Reembolso de una venta con canje** | Cajero + gerente | Reembolso total de una venta con canje. | La ficha muestra "Revertidos" y "Canje devuelto": el cliente recupera sus sellos. Una venta de $0 no se reembolsa: se corrige con **Ajustar sellos**. |
| ☐ | **Reconciliación** | Mary | Revisar `/clientes/programa` al final del día. | No aparece el aviso de ventas sin sellos; si aparece, *Reconciliar* y avisar a Luis. |

---

## 2. Plan de datos reales

### 2.1 Qué se carga

| ☐ | Dato | Quién lo da | Dónde se carga | Notas |
|---|---|---|---|---|
| ☐ | **Negocio y sucursal** (nombre, zona horaria `America/Cancun`) | Mary | Pantalla de registro del negocio | La zona horaria decide el corte y las promociones por día. |
| ☐ | **Cuenta de dueña** con correo y contraseña reales | Mary | Registro | Contraseña mínimo 8 caracteres. Mary la elige ella misma; **nadie más la conoce**. |
| ☐ | **Catálogo real**: categorías, productos, grupos de opciones (guisados, complementos), precios por sección, impuestos, promociones (3x$100 de quesadillas verdes, 3x2 de pambazos...) | Mary / Luis | Pantallas de *Catálogo*, o el "seed de producción" de 2.3 | Revisar precio por precio contra el menú vigente. Ya existe el catálogo de Mary en `scripts/seed/catalogo.marykekas.ts` (tomado de marykekas.com el 2026-11-10): **revisar que siga vigente**. |
| ☐ | **Fotos de productos** | Mary | *Catálogo > producto* | Hasta 5 MB por foto; se convierten a WebP. Las fotos del seed salen del sitio de Mary: confirmar que se puede usar. |
| ☐ | **Mesas** | Mary | *Catálogo > Mesas* | El seed trae "Mesa 1" a "Mesa 6" y "Barra": ajustar a las reales. |
| ☐ | **Empleados** con nombre, puesto y PIN de caja | Mary | *Empleados* | PIN de 4 a 6 dígitos, **elegidos por cada persona** o por Mary, nunca `1111`, `2222`, `1234`... |
| ☐ | **PIN de autorización** de dueña y gerentes | Mary / gerente | *Mi PIN de autorización* | Exactamente 6 dígitos; distinto del PIN de caja. |
| ☐ | **PIN de checada y horarios** | Mary | *Equipo > Empleados / Horarios* | Se recomiendan 6 dígitos. Después se arma la semana (hay *Copiar semana anterior*). |
| ☐ | **Propinas** (modo y reparto por áreas, deben sumar 100 %) | Mary | `/settings/tips` | Mary decide: por empleado o todo al negocio. |
| ☐ | **Datos de impresión**: ancho del papel, encabezado y pie del ticket | Mary + Luis | `/settings/impresion` | Un contador debe decir qué debe llevar el ticket (RFC, dirección, leyenda). |
| ☐ | **Nombre comercial y logo** | Mary | `/settings/negocio` | El logo se guarda en un bucket privado. |
| ☐ | **Modalidad de cocina** | Mary | `/settings/cocina` | Impresora o Tablet. |
| ☐ | **Equipos vinculados** | Luis | *Vincular esta computadora como caja* | Las cookies de vinculación son por equipo: se vinculan **en el sitio de producción**, no se copian. |



**Inventario (costeo, Etapa 1):** el seed de producción **no** carga insumos, recetas ni metas (los de ejemplo viven solo en el seed de desarrollo). Mary Kekas debe aportar lista de insumos con presentación y precio, gramos por porción, si pambazo/huarache llevan 1.5× y el extra media porción, tandas, desechables y meta de margen; se capturan en `/inventario`. Detalle en `docs/INVENTARIO.md`.

### 2.2 Cómo: dos caminos, uno recomendado

**Camino A: captura por las pantallas.** Mary se registra en `/register`, Luis o Mary cargan el catálogo con las pantallas del sistema y Mary revisa. Sin usuarios de prueba en ningún momento.

**Camino B (recomendado): `npm run seed:produccion` (ver 2.3).** Crea el negocio, la sucursal con su zona horaria, la cuenta de Mary, comprueba los impuestos, crea las mesas y, si se pide, carga el catálogo de Mary Kekas. Sin usuarios de prueba, sin PIN, sin ventas. Después Mary da de alta a su personal en las pantallas.

### 2.3 Seed de producción (`npm run seed:produccion`, `scripts/seed/produccion.ts`)

Paso a paso completo en `docs/DESPLIEGUE.md` (paso 8). Resumen:

| Qué | Cómo |
|---|---|
| **Entrada** | Solo variables de entorno `SEED_PROD_*` (nunca valores por omisión del seed de prueba): `SEED_PROD_ORG_NAME`, `SEED_PROD_OWNER_EMAIL`, `SEED_PROD_OWNER_PASSWORD`, `SEED_PROD_OWNER_NAME`; opcionales `SEED_PROD_BRANCH_NAME` (Matriz), `SEED_PROD_TIMEZONE` (`America/Cancun`), `SEED_PROD_TABLES` ("Mesa 1,Mesa 2,Barra"). Más las tres de Supabase (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`). |
| **Opciones** | `--catalogo=vacio` (por omisión) o `--catalogo=marykekas`; `--fotos` (baja las fotos de marykekas.com, solo si Mary lo autorizó); `--mesas="Mesa 1,Barra"`; `--simular` (valida y muestra el plan sin conectarse); `--confirmo=<host>` (obligatoria fuera de local). |
| **Qué crea** | La cuenta de la dueña (confirmada; si ya existe, **no** cambia su contraseña), el negocio y su sucursal con `register_org` como ella (el mismo camino que la app), la zona horaria, las mesas, y el catálogo opcional. Comprueba IVA 16 %, IVA 0 % y Exento (los siembra la base). |
| **Qué NUNCA crea** | Empleados, gerentes, PIN de caja, de autorización o de checada, propinas, horarios, equipos vinculados, turnos ni ventas. No importa `marykekas.data.ts` (los datos de prueba): el catálogo vive aparte en `scripts/seed/catalogo.marykekas.ts`. |
| **Protecciones** | Se niega con correos de prueba o reservados (`.test`, `.local`, `.invalid`, `example.com`, `@staff.invalid`…) y con contraseñas débiles o conocidas (mínimo 12 caracteres, variadas, sin el correo ni `marykekas-prueba-local-1`). Contra Supabase en la nube exige HTTPS y `--confirmo=<host exacto>` (por ejemplo `--confirmo=abcd1234.supabase.co`), para no sembrar el proyecto equivocado. Nunca imprime la contraseña ni las claves. |
| **Idempotente** | Busca por nombre y **solo crea lo que falta**. No toca lo que ya existe: precios editados, productos desactivados, promociones y mesas se conservan. Un producto se configura (grupos, precios, activo) solo si aún no tiene ningún precio por sección (corrida anterior a medias). |
| **Pruebas** | `tests/lib/seed-produccion.test.ts` (protecciones) y `tests/db/seed_produccion.test.ts` (contra Supabase local: sin cuentas `@marykekas.test`, una sola membresía, sin PIN, sin personas ni ventas; dos corridas no duplican; no pisa ediciones). |

El seed de desarrollo sigue igual y **solo** corre en local (`npm run seed:marykekas`, guardia `assertLocalSupabaseUrl`). Lo que hace y por qué no va a producción:

| Paso del seed de desarrollo | Qué hace | ¿Va a producción? |
|---|---|---|
| Guardia local (`assertLocalSupabaseUrl`) | Se niega a correr si la URL de Supabase no es `localhost`/`127.0.0.1` | **Se queda.** El seed de producción tiene su propia protección (`--confirmo`). |
| 1. Dueño de prueba (`owner@marykekas.test`) | Crea una cuenta con contraseña conocida | **NO** (el de producción usa el correo y la contraseña reales del entorno) |
| 2. Negocio "Mary Kekas (prueba)" y sucursal Matriz | Registra el negocio con `register_org` como ese dueño | **NO** (el de producción usa `SEED_PROD_ORG_NAME`) |
| 3. Impuesto por defecto (IVA 16 %) | Lo siembra la base | Ya viene de la base; el de producción lo comprueba |
| 4 a 7. Categorías, grupos/secciones/opciones, productos, promociones | Catálogo de Mary (`catalogo.marykekas.ts`). **Ojo:** el de desarrollo vuelve a fijar grupos, precios y "activo" en cada corrida | **SÍ** con `--catalogo=marykekas`, que solo crea lo que falta |
| Fotos (descarga de marykekas.com) | Sube fotos al bucket `catalog` | **SÍ**, solo con `--fotos` y si Mary lo autorizó |
| 8. Mesas | 7 mesas | **SÍ**, las reales con `SEED_PROD_TABLES` o `--mesas` |
| 9. Empleados de prueba (Cajero Uno 1111, Mesero Uno 2222, Cocinero Uno 3333), gerente de prueba, PIN de autorización 123456 y 654321 | Usuarios con PIN públicos | **NUNCA** |
| Propinas (Servicio 60 %, Cocina 30 %, Caja 10 %) | Configuración de ejemplo | **No**: las decide Mary en `/settings/tips` |
| Reloj checador: Ana 4321 y Cajero Uno 5111 con turnos de ejemplo | Personas y horarios de prueba | **NUNCA** |

**Nunca** correr `npm run seed:marykekas` ni `npm run seed:demo-ventas` contra el proyecto de la nube (los dos lo rechazan, y no hay que quitarles la guardia). En la nube solo se usa `npm run seed:produccion`.

### 2.4 Lo que NUNCA debe existir en producción

| ☐ | Qué | Dónde está hoy | Cómo verificar |
|---|---|---|---|
| ☐ | Cuentas `owner@marykekas.test` y `manager@marykekas.test` y sus contraseñas (`marykekas-prueba-local-1`, `marykekas-gerente-local-1`) | `scripts/seed/seed.env.example`, `docs/USUARIOS_DE_PRUEBA.md` | En Supabase (Auth > Users) no existe ningún correo `@marykekas.test`. |
| ☐ | Empleados de prueba: Cajero Uno (1111), Mesero Uno (2222), Cocinero Uno (3333), Gerente Uno | `marykekas.data.ts` | *Empleados* solo lista a personas reales. |
| ☐ | PIN de autorización `123456` (dueño) y `654321` (gerente) | `marykekas.data.ts` | Mary y cada gerente fijan **los suyos**. |
| ☐ | Personas de checada de prueba: Ana (4321), Cajero Uno (5111) y sus turnos | `marykekas.data.ts` | *Equipo* solo lista a personas reales. |
| ☐ | Negocio "Mary Kekas (prueba)" | Seed | El único negocio es el real. |
| ☐ | Cualquier PIN fácil (`1111`, `1234`, `0000`...) | Costumbre | Revisar con cada empleado al darlo de alta. |
| ☐ | El valor de `PIN_PEPPER` y `DEVICE_COOKIE_SECRET` **de desarrollo** | `.env.local` de la computadora de Luis | Los de producción se generan nuevos (3.3). |
| ☐ | La clave `service_role` en el navegador, en el repositorio o en el chat | — | Solo en variables de entorno del servidor. |
| ☐ | `docs/USUARIOS_DE_PRUEBA.md`, `scripts/seed/` con credenciales | Repositorio | Es público dentro del repositorio: por eso esas credenciales **valen solo en local**. Si el repositorio sale a un lugar público, no hay nada secreto ahí, pero tampoco deben existir en la nube. |
| ☐ | Datos de las pruebas del primer día (ventas, folios, checadas de prueba) | La propia base | Al terminar las pruebas de la sección 1, decidir con Mary: o se **borran** y el folio arranca en 1 (lo más limpio: crear de nuevo el negocio, o restaurar un respaldo anterior a las pruebas), o se aceptan como parte del historial. **Decidirlo antes**, no después. |

---

## 3. Decisiones de despliegue pendientes de Luis

Marcar cada decisión con fecha y quién la tomó. La base técnica de cada punto está en `docs/PRE_PRODUCCION.md` (sección entre paréntesis) y en `docs/ARQUITECTURA.md`.

### 3.1 Dónde vive la aplicación

| ☐ | Decisión | Opciones | Lo que ya se sabe |
|---|---|---|---|
| ☐ | **Hospedaje de la app** | Vercel (la opción prevista en `PROJECT_CONTEXT.md`) u otro servidor de Node | Next.js 16 sin estado en el servidor (escala solo). Requisitos del código: (a) `sharp` con binarios para el runtime (en Cloudflare Workers `sharp` **no corre**: hay que quedarse en un runtime de Node); (b) **poder lanzar un proceso hijo** y que `sharp` esté en `node_modules`, porque el SVG del logo se rasteriza así (`src/lib/branding/svg-raster.ts`; si no, los SVG fallan pero PNG/JPG/WebP siguen); (c) cuerpo de acciones de servidor de 6 MB. Probar el despliegue de prueba con la subida de un logo SVG y una foto. |
| ☐ | **Proyecto de Supabase en la nube** | Plan, región, nombre | Crear aparte un proyecto de **pruebas (staging)** y otro de **producción**: las migraciones y `tests/db/pin_access.test.ts` se corren primero contra staging (`PRE_PRODUCCION.md`, bloqueo 3). Elegir región cercana a Cancún (por ejemplo la de EE. UU. este o México si existe). |
| ☐ | **Dominio y HTTPS** | Dominio propio o subdominio de Mary Kekas / Ing. Wolf | **HTTPS es obligatorio**: sin él no hay cámara del checador (`getUserMedia`) y `crypto.randomUUID()` no existe en el POS. Vercel lo da de serie. Poner `site_url` y redirecciones de Auth con el dominio real. Decidir también si el nombre "Table St." sale a la vista del cliente (es **provisional**, ver `PROJECT_CONTEXT.md`). |
| ☐ | **Quién paga y quién es dueño de las cuentas** | Cuenta del hospedaje y de Supabase a nombre de Mary o de Ing. Wolf | Definir a quién pertenece cada cuenta y cómo se entregan las claves si cambia el proveedor. |

### 3.2 Variables de entorno

Ninguna secreta va al repositorio. Se configuran en el panel del hospedaje (y en el de Supabase, cuando aplique). Todas salen de `.env.local.example` y del código. Paso a paso en `docs/DESPLIEGUE.md`.

| ☐ | Variable | Dónde se usa | Pública | Cómo se obtiene | Qué pasa si falta o cambia |
|---|---|---|---|---|---|
| ☐ | `NEXT_PUBLIC_SUPABASE_URL` | Todo | Sí (va al navegador) | Panel de Supabase > Project Settings > API | La app no arranca. |
| ☐ | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Todo | Sí | Panel de Supabase (anon / publishable key) | La app no arranca. |
| ☐ | `SUPABASE_SERVICE_ROLE_KEY` | Servidor y `src/proxy.ts`; vincular equipos, fotos, logos | **NO. Secreta.** Nunca con prefijo `NEXT_PUBLIC_` | Panel de Supabase (service_role / secret key) | Falla la vinculación de equipos, el proxy y las subidas. Debe estar en el **entorno de ejecución** del despliegue, no solo en la compilación. Si se filtra: rotarla de inmediato. |
| ☐ | `PIN_PEPPER` | Hash de los PIN | **NO. Secreta.** | `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` (mínimo 32 caracteres) | Si falta o es corta el servidor se niega a operar. **Si se cambia, todos los PIN dejan de valer** y hay que restablecerlos. Guardarla en un lugar seguro **fuera** del hospedaje (respaldo). |
| ☐ | `DEVICE_COOKIE_SECRET` | Firma la cookie que vincula cada equipo | **NO. Secreta.** | Igual que arriba (mínimo 32) | Si se cambia, **todas las cajas quedan desvinculadas** (es la forma de revocarlas todas de golpe). |
| ☐ | `CRON_SECRET` | Tareas programadas (`/api/cron/clock-photos`, borrado de fotos del checador, 3.7) | **NO. Secreta.** | Igual que `PIN_PEPPER` (mínimo 32) | Sin ella la tarea responde 503 y **no borra nada** (las fotos se acumulan). Vercel Cron la envía sola en `Authorization: Bearer …` si la variable existe en el proyecto. Cambiarla no afecta a nadie más. |
| ☐ | `LOGO_SVG_SIDE` | Tamaño al rasterizar un logo SVG | No | Opcional; por omisión 512 | Solo ajusta el lado mayor del logo. No hace falta definirla. |
| ☐ | `SUPABASE_DB_URL` | **Solo pruebas** de base de datos | — | — | **No** va al despliegue. Las pruebas se niegan a correr contra algo que no sea la máquina local. |

Valores distintos en staging y producción para **todas** las secretas.

### 3.3 Configuración de Supabase en la nube (bloqueos de `PRE_PRODUCCION.md`)

Resumen de lo que `PRE_PRODUCCION.md` ya pide marcar en la sección *BLOQUEOS DE DESPLIEGUE*; no reemplaza esa lista:

| ☐ | Qué | Nota |
|---|---|---|
| ☐ | **Send-Email hook** que rechace el dominio interno `@staff.invalid` | Sin él, una cuenta interna de empleado puede pedir recuperación y adivinar el código desde fuera. |
| ☐ | **Límite de verificaciones de GoTrue** (`token_verifications`) dimensionado | Cada entrada con PIN consume una; el valor de fábrica (30 cada 5 min) no alcanza para un cambio de turno. |
| ☐ | Confirmar el disparador `users_guard_staff` y `revoke_staff_sessions` | Correr `tests/db/pin_access.test.ts` contra el proyecto de pruebas. |
| ☐ | Confirmación de correo, contraseña de mínimo 8, límites de tasa y CAPTCHA | Decidir y configurar en el panel. |
| ☐ | Tope de sesión `timebox = 12h`, `inactivity_timeout = 8h` | `config.toml` **no** configura producción. |
| ☐ | `enable_manual_linking = false`; teléfono y anónimos desactivados | — |
| ☐ | `max_rows` del API de datos **mayor o igual a 1000** | El catálogo se pagina de 1000 en 1000: menos lo truncaría en silencio. |
| ☐ | Buckets **`catalog`** (público de lectura), **`clock-photos`** (privado, 2 MB, solo `image/webp`) y **`business-logos`** (privado, 2 MB, PNG/WebP) | Revisar que existan con esos límites y sin políticas de escritura para clientes; si alguno se hizo a mano antes, la migración **no** lo corrige. |
| ☐ | Privilegios por defecto de `supabase_admin` en `public` | Revisar y revocar (lo creado desde el panel nace abierto). |
| ☐ | **NUNCA `supabase config push` con los valores locales** | Los de `config.toml` (`sign_in_sign_ups = 10000`, `token_verifications = 10000`) son de desarrollo. |

### 3.4 Migraciones 0001 a 0057, en orden

| ☐ | Paso | Nota |
|---|---|---|
| ☐ | Aplicar **todas** las migraciones de `supabase/migrations/` (`0001` a `0052` al escribir esto; la última es `0057_print_stations.sql`; revisar la carpeta por si hay más) con `supabase db push` (paso a paso en `docs/DESPLIEGUE.md`, paso 5) | En una base **nueva** el orden de archivos es el correcto. La nota sobre `0029` (se aplicó en desarrollo después de `0030`-`0032`) solo importa en una base ya migrada, donde se usa `--include-all`. |
| ☐ | **Primero en staging**, luego en producción | Regla de `docs/ARQUITECTURA.md`: nunca a mano en el panel. |
| ☐ | Después de migrar, correr las pruebas de base contra staging | En especial `tests/db/pin_access.test.ts`. |
| ☐ | La migración `0008` borra los PIN de autorización existentes y exige 6 dígitos | En base nueva no afecta; solo se avisa si algún día se migra una base con datos. |
| ☐ | **`0058_customers_loyalty.sql` (clientes y sellos) solo con autorización explícita de Luis** y **después de revisar el aviso de privacidad** (`docs/AVISO_PRIVACIDAD_CLIENTES.md`) | Con respaldo previo. Es compatible con la app actual (base primero, luego interfaz); da los permisos nuevos a los negocios existentes. Sin migración de bajada: se corrige hacia adelante o con el interruptor del programa. |
| ☐ | **`0059_loyalty_redeem.sql` (canje en caja) después de 0058, con las mismas condiciones** (autorización explícita de Luis, respaldo previo) y **fuera de horario** | Reemplaza `_recalc_order`, `sales_report` y `sales_orders_page` y añade disparadores a `orders`: aplicarla sin cuentas abiertas. **Hoy no está aplicada** fuera de la base local. |

### 3.5 Respaldos y recuperación

| ☐ | Decisión | Nota |
|---|---|---|
| ☐ | **Respaldo automático de la base** | Los respaldos diarios y la recuperación a un punto en el tiempo dependen del plan de Supabase: elegir un plan que los incluya. Confirmar cada cuánto y por cuánto tiempo se guardan. |
| ☐ | **Respaldo propio, semanal** | Un volcado de la base (`pg_dump`) guardado fuera de Supabase y fuera del hospedaje. Los archivos de los buckets (fotos del catálogo, logos y fotos del checador) **no** vienen en el volcado de la base: decidir si se respaldan aparte. |
| ☐ | **Prueba de restauración** | Un respaldo que nunca se restauró no es un respaldo: hacer una restauración de prueba a un proyecto de staging antes de abrir. |
| ☐ | **Guardar los secretos** | `PIN_PEPPER`, `DEVICE_COOKIE_SECRET` y la clave `service_role` en un gestor de contraseñas. Perder `PIN_PEPPER` equivale a perder todos los PIN. |
| ☐ | **Sobre restaurar**: ventas hechas después del respaldo se pierden; decidir con Mary qué se hace en ese caso (papel y captura posterior). | — |

### 3.6 Fuente Inter

Hoy la fuente se descarga de Google Fonts **al compilar** (`next/font/google` en `src/app/layout.tsx`); el resultado queda dentro del paquete, así que **en producción el navegador no pide la fuente a Google** y no hay riesgo de que el restaurante se quede sin ella por una caída externa. El pendiente de `PRE_PRODUCCION.md` es revisar si se quiere **autoalojar** (guardar los archivos de la fuente en el repositorio con `next/font/local`) para que la compilación no dependa de la red de Google. Decisión sugerida: mantener Google Fonts para el piloto y autoalojar si la compilación en el hospedaje llega a fallar por red.

| ☐ | Mantener `next/font/google` en el piloto | ☐ Autoalojar con `next/font/local` antes del piloto |
|---|---|---|

### 3.7 Retención de fotos del checador

**Plazo decidido (2026-11-28):** se conservan el **mes en curso y 10 días más**, por mes de calendario en la zona horaria de la sucursal (`America/Cancun`). Las fotos de un mes M se borran cuando pasan 10 días del fin de M: las de noviembre se conservan hasta el 10 de diciembre a las 23:59 y se borran desde el 11 de diciembre a las 00:00 (hora de Cancún). Es lo que dice el aviso de `docs/AVISO_PRIVACIDAD_CHECADOR.md`.

**Cómo funciona el borrado automático (ya construido):**

- **Ruta** `GET /api/cron/clock-photos` (`src/app/api/cron/clock-photos/route.ts`), que llama a `purgeClockPhotos` (`src/lib/clock/purge.ts`). El corte por sucursal lo calcula `photoRetentionCutoff` (`src/lib/clock/retention.ts`): medianoche local del día 1 del mes que contenía "hoy − 10 días".
- **Programación:** Vercel Cron, en `vercel.json`, **una vez al día a las 09:00 UTC** (04:00 en Cancún, con el negocio cerrado). El plan Hobby de Vercel solo permite crons diarios, y basta: una foto vence a lo sumo un día tarde. En otro hospedaje, cualquier programador sirve: `curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://<dominio>/api/cron/clock-photos`.
- **Protección:** cabecera `Authorization: Bearer <CRON_SECRET>`, comparada en tiempo constante (`src/lib/cron/auth.ts`). Sin `CRON_SECRET` en el entorno responde **503** y no hace nada; con otro secreto, **401**. El proxy no corre en `/api/cron/` (no hay sesión). La respuesta solo trae conteos (`expired`, `orphans`, `failures`), nunca rutas, nombres ni ids; con algún fallo responde 500 para que se vea en el registro de Vercel.
- **Qué hace:** por cada sucursal, borra el archivo del bucket privado `clock-photos` y **después** pone `photo_path` en nulo (filtrando por `org_id`, `id` y la ruta exacta; `photo_status` queda `taken`, igual que "Borrar foto"). Hasta 2000 fotos por corrida, en lotes de 100; lo que falte sigue al día siguiente.
- **Idempotente y tolerante a fallos:** si Storage falla, la fila conserva su ruta y se reintenta en la siguiente corrida; si falla la base después de borrar el archivo, la siguiente corrida "borra" un archivo que ya no existe (Storage no da error) y pone el nulo. Correrla dos veces no borra nada más.
- **Huérfanos:** en la misma corrida borra los archivos del bucket a los que no apunta ninguna checada (por ejemplo, si falló el borrado en Storage de "Borrar foto"), solo si tienen más de 60 minutos. Un archivo que una checada usa nunca es huérfano.
- **Nunca** borra una foto del mes en curso de su sucursal (el corte siempre es anterior al día 1 local del mes actual), ni una ruta que no tenga la forma `negocio/sucursal/<uuid>.webp` de su propia fila.

**Por qué una ruta y no una función SQL con `pg_cron`:** el archivo vive en Storage y Supabase desaconseja (y en versiones recientes bloquea) borrar objetos con SQL directo sobre `storage.objects`: borraría la fila de metadatos y dejaría el archivo en el almacenamiento. Hay que pasar por la API de Storage, que solo se llama desde el servidor con la clave de servicio. La ruta reutiliza el mismo cliente y la misma regla de rutas que "Borrar foto", no necesita migración ni permisos nuevos en la base (el disparador `time_entries_guard` ya solo permite poner `photo_path` en nulo), y se prueba con Supabase local (`tests/db/clock_photo_purge.test.ts`).

| ☐ | Decisión | Nota |
|---|---|---|
| ☑ | **Cuántos días se conservan** | Mes en curso + 10 días (decidido el 2026-11-28). Si el contador pide otro plazo, se cambia `PHOTO_GRACE_DAYS` o la regla en `src/lib/clock/retention.ts` **y** el aviso de privacidad. |
| ☐ | **Tarea programada de borrado activa en producción** | Construida. Falta: `CRON_SECRET` en las variables del proyecto de Vercel (3.2), desplegar, y comprobar en Vercel > *Cron Jobs* que corre y responde 200. Mientras no esté activa, Mary borra a mano ("Borrar foto"). |
| ☐ | **Aviso de privacidad al empleado** (qué se guarda, para qué, quién lo ve, cuánto) y consentimiento si el contador lo pide | **Antes** de encender la cámara (`docs/AVISO_PRIVACIDAD_CHECADOR.md`). Si no está listo: pedir que la cámara quede **sin permiso** (la checada funciona sin foto). |
| ☑ | **Limpieza de fotos huérfanas** (si falla el borrado en Storage) | Incluida en la misma tarea (archivos sin checada de más de 60 minutos). |

### 3.8 Bitácora de ediciones de turnos pasados

`PRE_PRODUCCION.md` (Bloque 4): quien tenga `schedule.manage` puede cambiar o borrar **turnos ya pasados** y con eso cambiar retardos y faltas ya calculados **sin dejar rastro** (las checadas sí piden comprobante).

| ☐ | Opción | Nota |
|---|---|---|
| ☐ | **A. Anotar en `access_log`** los cambios a turnos con fecha pasada | Requiere una migración (quién, qué día, antes y después). |
| ☐ | **B. Rechazar** cambios anteriores a hoy menos N días | Más simple, menos flexible. |
| ☐ | **C. Aceptarlo en el piloto** | Con la condición de que solo Mary y los gerentes tengan `schedule.manage`, y de que las horas no se usen para nómina sin revisión de un contador. |

### 3.9 Otros pendientes que conviene decidir ya

| ☐ | Tema | Referencia |
|---|---|---|
| ☐ | Barrido semanal de logos huérfanos (`node scripts/brand/sweep-orphans.mjs`) programado en el alojado | `PRE_PRODUCCION.md`, Personalización |
| ☐ | Confirmar que el runtime permite lanzar procesos y que `sharp` está presente (si no, los logos SVG fallan) | `PRE_PRODUCCION.md`, Personalización |
| ☐ | Una consulta más por petición (`device_exists`): vigilar la latencia | `PRE_PRODUCCION.md`, Dispositivos |
| ☐ | **Re-vincular cada equipo una vez** después de desplegar (las cookies v1 ya no valen; en un piloto nuevo, todos se vinculan por primera vez) | `PRE_PRODUCCION.md`, Dispositivos |
| ☐ | Revisar nombre del producto e IMPI antes de vender a otros negocios | `PROJECT_CONTEXT.md` |
| ☐ | PIN de caja de 4 dígitos es adivinable (10 000 combinaciones; 5 intentos cada 5 min); considerar exigir 6 dígitos | `PRE_PRODUCCION.md`, T5 y Bloque 4 |

---

## 4. Listo para piloto y primera semana

### 4.1 Criterios de "listo para piloto"

Todos deben estar marcados **antes** de abrir al público con Table St. como caja principal.

| ☐ | Criterio |
|---|---|
| ☐ | La aplicación responde por **HTTPS** en el dominio real, en la computadora de caja y en las tabletas, sin avisos de certificado. |
| ☐ | Las migraciones `0001` a `0052` (o la última de la carpeta) están aplicadas en producción y en staging; las pruebas de base pasaron contra staging. |
| ☐ | Todas las variables de la sección 3.2 están en producción, con valores **nuevos** y guardadas en un gestor de contraseñas. |
| ☐ | Los bloqueos de la sección 3.3 están resueltos o aceptados por escrito por Luis y Mary. |
| ☐ | **No existe** ningún dato ni cuenta de la sección 2.4 en producción. |
| ☐ | El catálogo real fue revisado por Mary, producto por producto (precios, opciones, promociones del día). |
| ☐ | Todas las pruebas de la sección 1 están marcadas, o las que no se pudieron hacer tienen una solución alterna escrita (por ejemplo "la cámara queda desactivada"). |
| ☐ | La impresora saca comanda, cuenta y recibo legibles **sin ventana de impresión**. |
| ☐ | Mary y al menos un gerente saben: abrir y cerrar turno, reembolsar, cambiar cocina a Impresora, y reimprimir. |
| ☐ | Hay un respaldo hecho **y restaurado en prueba** (3.5). |
| ☐ | Hay un **plan B en papel** para la caja (talonario y calculadora) y todos saben dónde está. |
| ☐ | Cada empleado tiene su PIN y entregó firmado el aviso de privacidad del checador (o la cámara está desactivada). |
| ☐ | Luis tiene acceso a los registros del hospedaje y a Supabase, y Mary tiene su teléfono para avisarle de fallos. |
| ☐ | Hay una prueba automática verde de la rama que se despliega (`npx vitest run`, `npx tsc --noEmit`, `npx eslint src tests scripts`, `npm run build`). |

### 4.2 Plan de la primera semana

**Recomendación:** durante los primeros días, **operar en paralelo**: la caja anterior (o el papel) sigue disponible, y al cierre de cada día se compara el total de Table St. contra el de la otra fuente.

| Día | Qué se hace | Quién |
|---|---|---|
| **Antes (día 0)** | Pruebas de la sección 1 y criterios de 4.1. Respaldo manual hecho. | Luis + Mary |
| **Día 1** | Horario flojo (por ejemplo, solo comidas) o un solo turno. Luis **presente** en el local. Se revisan los totales al cierre contra el papel. | Luis, Mary |
| **Día 2 y 3** | Operación normal con Luis disponible por teléfono todo el horario. Revisión al cierre del corte de caja. | Mary, Luis (remoto) |
| **Día 4 a 6** | Se quita el papel de respaldo si los totales coincidieron tres días. Revisar checador y propinas por primera vez con datos reales. | Mary |
| **Día 7** | Reunión de 30 minutos: qué falló, qué molestó, qué falta; se decide continuar, ajustar o volver atrás (4.5). | Luis + Mary |

#### Qué observar cada día

| ☐ | Qué | Dónde | Señal de alarma |
|---|---|---|---|
| ☐ | **Corte de caja** | Pantalla de corte | Diferencia distinta de cero que no se explique (billete falso, cambio mal dado, un reembolso sin anotar). Mary lo anota. |
| ☐ | **Totales contra el papel o la caja anterior** | Fin de día | Cualquier diferencia: revisar folio por folio. |
| ☐ | **Folios** | Ventas | Salto o repetición de folios (no debe haber). |
| ☐ | **Impresión** | La caja | Tickets que no salen, salen cortados o salen dos veces. El aviso "No se pudo imprimir". |
| ☐ | **Tableta de cocina** | `/cocina` | Rondas que tardan en aparecer, "sin conexión" frecuente, la tableta apagada o cerrada. |
| ☐ | **Cobro** | Caja | Cobros lentos, errores al cobrar, "sesión expirada" a mitad de venta. |
| ☐ | **PIN y bloqueos** | Pantalla de PIN | Empleados bloqueados por intentos fallidos (5 intentos bloquean 5 minutos) o que no pueden entrar al cambio de turno. |
| ☐ | **Checador** | `/checador`, *Equipo* | Checadas que no se guardan, fotos que no se toman, horas que no coinciden. |
| ☐ | **Velocidad** | Todo | Pantallas que tardan más de unos segundos. |
| ☐ | **Panel de Supabase** | Panel | Errores, uso de base de datos y de almacenamiento. |
| ☐ | **Respaldo** | Panel | El respaldo diario existe. |

### 4.3 Cómo reportar fallos

Un solo canal para no perder nada: **un grupo de WhatsApp entre Mary (o su encargado) y Luis**, y una hoja de registro simple (una fila por problema).

Cada reporte debe decir:

| Campo | Ejemplo |
|---|---|
| Hora y día | "Viernes 14:35" |
| Equipo | "Caja 1" / "Tableta de cocina" / "Checador" |
| Quién estaba usando | "Cajero Uno" |
| Qué se quería hacer | "Cobrar la cuenta de la Mesa 3" |
| Qué pasó | "Dijo 'sesión expirada' y no cobró" (**foto o captura de pantalla**) |
| Folio o mesa | "Folio 57, Mesa 3" |
| ¿Se perdió dinero o se detuvo la venta? | "Sí, se detuvo la venta 10 minutos" |

**Prioridad:**

| Nivel | Qué es | Respuesta |
|---|---|---|
| **Alta (detiene el negocio)** | No se puede vender, cobrar o entrar con PIN; la base no responde | Luis responde de inmediato; Mary pasa al **plan B en papel** y apunta la venta para capturarla después. |
| **Media** | Algo funciona mal pero se puede trabajar (impresión falla, tableta de cocina sin conexión) | Mismo día. Se usa el plan alterno (Impresora en lugar de Tablet, *Reimprimir*). |
| **Baja** | Texto, diseño o molestias | Se junta y se revisa en la reunión del día 7. |

**Qué NO hacer:** nadie borra dinero, cuentas o ventas a mano en la base para "arreglar" un problema; todo cambio pasa por la aplicación (reembolso, anulación con PIN de gerente). Si algo exige tocar la base, lo hace Luis con una migración o una función, anotándolo.

### 4.4 Plan alterno por falla

| Falla | Qué hace Mary mientras tanto |
|---|---|
| **Sin internet** | Papel y calculadora para vender; apuntar cada venta (hora, mesa, productos, forma de pago) y capturarla al volver, cuando se pueda. Table St. **no** trabaja sin conexión. |
| **Impresora no imprime** | Seguir vendiendo (la impresión nunca detiene la venta). Cambiar la cocina a Tablet, o dictar la comanda; *Reimprimir comanda* cuando vuelva. |
| **Tableta de cocina sin conexión** | Cambiar la modalidad a *Impresora* en `/settings/cocina`. |
| **Un empleado bloqueado por PIN** | Esperar 5 minutos; el gerente puede restablecer el PIN en *Empleados*. |
| **La aplicación no abre** | Papel; llamar a Luis. |
| **Se perdió la cookie de una caja** | Luis la vuelve a vincular (1 minuto). |

### 4.5 Cómo volver atrás

Hay tres niveles, del más ligero al más pesado. Decidirlos antes del día 1.

| Nivel | Cuándo | Qué se hace | Qué se pierde |
|---|---|---|---|
| **1. Volver al papel por un rato** | Falla alta que no se arregla pronto | Mary vende en papel y captura después. Nada se desinstala. | Nada. |
| **2. Volver a la versión anterior de la app** | Una actualización dejó un error (no los datos) | Con el hospedaje: regresar al despliegue anterior (en Vercel, *Promote to Production* de la versión previa). **Ojo:** si esa versión ya aplicó migraciones, la versión anterior de la app **puede** no ser compatible con la base. Por eso las migraciones se prueban en staging y se aplican **antes** del cambio de la app, solo si son compatibles hacia atrás. | Los cambios de esa versión. |
| **3. Restaurar la base desde respaldo** | Datos dañados o borrados | Restaurar el respaldo (3.5). Antes de hacerlo, **exportar** lo que sí está bien si se puede (ventas del día). | Todo lo posterior al respaldo (ventas, cobros, checadas). Mary lo reconstruye del papel. |
| **Salir del piloto** | La reunión del día 7 decide que no sirve | Se vuelve al sistema anterior; se **exportan** las checadas (CSV de *Equipo*) y se conservan los cortes; los datos quedan en Supabase hasta que Mary decida borrarlos. | Nada de lo ya guardado, pero Table St. deja de usarse. |

### 4.6 Después de la primera semana

| ☐ | Qué |
|---|---|
| ☐ | Reunión del día 7 con la lista de fallos y decisiones. |
| ☐ | Actualizar `docs/PRE_PRODUCCION.md` marcando lo resuelto y añadiendo lo que apareció. |
| ☐ | Anotar en `docs/HISTORIAL.md` lo ocurrido en el piloto. |
| ☐ | Decidir qué entra primero del bloque siguiente (inventario, reportes, facturación) según lo que Mary haya echado de menos. |
