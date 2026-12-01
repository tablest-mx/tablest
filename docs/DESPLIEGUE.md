# Despliegue de Table St. (staging y producción)

Paso a paso para llevar Table St. de la computadora de desarrollo a la nube: **Vercel** (la app) y **Supabase** (base de datos, Auth y Storage). Se hace **dos veces**: primero en **staging** (pruebas) y, cuando todo pasa, en **producción**. Nada de esto lo hace el repositorio solo: cada paso lo ejecuta una persona con acceso a las cuentas.

Documentos relacionados: `docs/PILOTO.md` (decisiones y pruebas del primer día), `docs/PRE_PRODUCCION.md` (lista técnica completa; si algo aquí la contradice, vale `PRE_PRODUCCION.md`), `docs/ARQUITECTURA.md`.

Reglas que no cambian:

- **Ningún secreto va al repositorio, al chat ni a capturas de pantalla.** Los secretos viven en el panel de Vercel y en un gestor de contraseñas.
- **Valores distintos en staging y producción** para todos los secretos.
- **Nunca** `supabase config push` con los valores locales de `supabase/config.toml` (son de desarrollo).
- **Nunca** `npm run seed:marykekas` ni `npm run seed:demo-ventas` en la nube (los dos lo rechazan). En la nube solo `npm run seed:produccion`.

---

## 0. Antes de empezar

| ☐ | Qué | Nota |
|---|---|---|
| ☐ | Rama a desplegar con todo en verde | `npx supabase start`, `npx vitest run`, `npx tsc --noEmit`, `npx eslint src tests scripts`, `npm run build`. |
| ☐ | Node 20 o más nuevo y `npx supabase --version` en la computadora de Luis | El CLI de Supabase va en las dependencias de desarrollo. |
| ☐ | Gestor de contraseñas listo (1Password, Bitwarden…) | Ahí se guardan las claves de Supabase, `PIN_PEPPER`, `DEVICE_COOKIE_SECRET`, `CRON_SECRET` y la contraseña de la base. |
| ☐ | Dominio decidido (`PILOTO.md` 3.1) | HTTPS es obligatorio (cámara del checador y `crypto.randomUUID()` del POS). |

## 1. Cuentas (a nombre de quién)

Decisión de `PILOTO.md` 3.1. Recomendación: **las cuentas son del negocio** (correo del negocio de Mary, con verificación en dos pasos) y Luis entra como **miembro invitado** de cada una; así, si cambia el proveedor, se le quita el acceso sin mover nada.

| ☐ | Cuenta | Para qué | Nota |
|---|---|---|---|
| ☐ | **GitHub** | El repositorio (privado) | Luis puede ser el dueño del repositorio y dar acceso de lectura al equipo de Vercel; o se crea una organización del negocio. |
| ☐ | **Vercel** | Hospedaje de la app y tareas programadas | El plan **Hobby es solo para uso personal no comercial**: un restaurante necesita el plan **Pro** (revisar precios y condiciones vigentes). Hobby solo permite crons diarios (basta para el borrado de fotos). |
| ☐ | **Supabase** | Base, Auth y Storage | Una **organización** con dos proyectos: `tablest-staging` y `tablest-produccion`. El plan gratuito pausa proyectos sin uso y no incluye respaldos diarios: para producción, un plan de pago con respaldos (revisar precios vigentes). |
| ☐ | **Dominio** | `https://<dominio>` | Donde se compre; los registros DNS apuntan a Vercel. |

## 2. GitHub → Vercel

1. Subir la rama a GitHub (lo hace Luis; este documento no hace `push`).
2. En Vercel: *Add New… > Project > Import Git Repository* y elegir el repositorio. Framework: **Next.js** (lo detecta solo). Comando de compilación: `npm run build`. Directorio raíz: el del repositorio.
3. **Runtime de Node** (no Edge): `sharp` necesita Node, y el logo SVG se rasteriza lanzando un proceso hijo (`src/lib/branding/svg-raster.ts`). No hay que configurar nada: las rutas usan Node por omisión.
4. **Rama de producción:** `main`. Las demás ramas generan despliegues de vista previa (*Preview*); úsalos con las variables de **staging**.
5. Antes del primer despliegue real, poner las variables del paso 6 (si no, la app no arranca).
6. Dominio: *Project > Settings > Domains*, agregar el dominio y seguir las instrucciones de DNS. Vercel emite el certificado HTTPS solo.
7. **Tareas programadas:** `vercel.json` ya declara el cron diario `/api/cron/clock-photos` a las 09:00 UTC (04:00 en Cancún). Vercel solo corre los crons en el despliegue de **producción**. Revisar después en *Project > Settings > Cron Jobs* que aparece.

## 3. Proyectos de Supabase (staging y producción)

Para **cada** proyecto:

1. *New project*: nombre (`tablest-staging` / `tablest-produccion`), **contraseña de la base** fuerte (generada por el gestor; se guarda ahí) y región cercana a Cancún (EE. UU. este, o la más cercana disponible).
2. Anotar el **Project ref** (la parte `abcd1234` de `https://abcd1234.supabase.co`). Es lo que se usa en `--confirmo=` del seed.
3. Copiar de *Project Settings > API* (o *API Keys*): la URL, la clave **anon/publishable** y la clave **service_role/secret**. La de servicio va **solo** al gestor y a Vercel.

## 4. Ajustes de Auth y Storage (`PILOTO.md` 3.3)

En el panel de cada proyecto. La lista completa y su porqué está en `PRE_PRODUCCION.md` (*BLOQUEOS DE DESPLIEGUE*); aquí el orden de trabajo:

| ☐ | Dónde | Qué |
|---|---|---|
| ☐ | *Authentication > URL Configuration* | **Site URL** = `https://<dominio>` (staging: el dominio o la URL de vista previa de staging). En *Redirect URLs*, solo ese dominio. |
| ☐ | *Authentication > Hooks* | **Send-Email hook** que rechace el dominio interno `@staff.invalid` (cuentas de empleado con PIN). |
| ☐ | *Authentication > Rate Limits* | Límite de **verificaciones de token** dimensionado para el cambio de turno (cada entrada con PIN consume una; 30 cada 5 min no alcanza). Los demás límites, los de fábrica o más estrictos. **Nunca** los de `config.toml`. |
| ☐ | *Authentication > Providers / Settings* | Confirmación de correo activa; contraseña mínima de 8; teléfono y acceso anónimo **desactivados**; `enable_manual_linking` desactivado; CAPTCHA si se decide. |
| ☐ | *Authentication > Sessions* | Tope de sesión 12 h e inactividad 8 h. |
| ☐ | *Project Settings > API* | `max_rows` **≥ 1000** (el catálogo se pagina de 1000 en 1000). |
| ☐ | *Storage* (después de migrar, paso 5) | Que existan `catalog` (lectura pública), `clock-photos` (privado, 2 MB, solo `image/webp`) y `business-logos` (privado, 2 MB, PNG/WebP), **sin** políticas de escritura para clientes. Las crean las migraciones; si alguno se creó a mano antes, la migración no lo corrige. |
| ☐ | *SQL* | Revisar y revocar los privilegios por defecto de `supabase_admin` en `public` (lo creado desde el panel nace abierto). |

## 5. Migraciones (`supabase db push`)

Se aplican **todas** las de `supabase/migrations/`, de `0001` a la última (hoy `0057_print_stations.sql`), **primero en staging**. Nunca a mano en el panel.

```sh
npx supabase login                                   # abre el navegador; token personal de Luis
npx supabase link --project-ref <ref-de-staging>     # vincula esta carpeta con el proyecto
npx supabase db push --remote --dry-run              # lista lo que aplicaría, sin aplicar
npx supabase db push --remote                        # aplica 0001…última en orden (pide la contraseña de la base)
```

- **Ojo con el CLI 3.x** (el del proyecto): `db push` y `db dump` trabajan con la base **local** salvo que se pase `--remote` (el proyecto vinculado). Sin `--remote` no toca la nube. Comprobar con `npx supabase db push --help` si se actualiza el CLI.
- **`0058_customers_loyalty.sql` (clientes y sellos)** se aplica a producción **solo con autorización explícita de Luis** y **después de revisar el aviso de privacidad** (`docs/AVISO_PRIVACIDAD_CLIENTES.md`; pendientes en `docs/PRE_PRODUCCION.md`, Clientes). Si al desplegar aún no está autorizada, dejarla fuera de la rama que se empuja. Guía en `docs/CLIENTES.md`.
- En una base **nueva** el orden de archivos es el correcto. La nota de `0029` (se aplicó en desarrollo después de `0030`-`0032`) solo importa en una base ya migrada, donde haría falta `--include-all`.
- Después de migrar staging: correr las pruebas de base contra staging, en especial `tests/db/pin_access.test.ts` (`PILOTO.md` 3.3). **Ojo:** las pruebas se niegan a correr contra algo que no sea local (`tests/db/helpers/local-env.ts`); para staging hay que decidir cómo (por ejemplo, un túnel local o una copia de la prueba con su propia guardia), y **nunca** contra producción.
- Cuando staging esté bien: `npx supabase link --project-ref <ref-de-produccion>` y repetir `db push --remote --dry-run` y `db push --remote`. Antes de cada `push`, confirmar a qué proyecto está vinculada la carpeta (lo muestra el `--dry-run`).

## 6. Variables de entorno en Vercel

*Project > Settings > Environment Variables*. Las de **producción** con el proyecto de producción; las de **Preview** con el de staging. Tabla completa (qué pasa si falta o cambia) en `PILOTO.md` 3.2; el ejemplo sin valores es `.env.local.example`.

| Variable | Valor | Secreta |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | URL del proyecto | No |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Clave anon/publishable | No |
| `SUPABASE_SERVICE_ROLE_KEY` | Clave service_role/secret | **Sí** (nunca con `NEXT_PUBLIC_`) |
| `PIN_PEPPER` | Generada (abajo) | **Sí**. Si cambia, todos los PIN dejan de valer |
| `DEVICE_COOKIE_SECRET` | Generada (abajo) | **Sí**. Si cambia, todas las cajas quedan desvinculadas |
| `CRON_SECRET` | Generada (abajo) | **Sí**. Sin ella el borrado de fotos responde 503 y no borra |
| `LOGO_SVG_SIDE` | Opcional (512) | No |

`SUPABASE_DB_URL` **no** va a Vercel (solo pruebas locales).

Generar cada secreto **por separado** (uno para cada variable y cada entorno) en la computadora de Luis y pegarlo directo en Vercel y en el gestor, sin guardarlo en archivos:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Da 43 caracteres (el mínimo es 32). Guardar `PIN_PEPPER` en el gestor es obligatorio: perderlo equivale a perder todos los PIN.

Después de poner las variables: *Deployments > Redeploy* para que tomen efecto.

## 7. Primer despliegue y comprobación

| ☐ | Prueba | Éxito |
|---|---|---|
| ☐ | Abrir `https://<dominio>` | Pantalla de entrada sin avisos de certificado. |
| ☐ | Tarea de fotos sin secreto: `curl -i https://<dominio>/api/cron/clock-photos` | `401` (con `CRON_SECRET` puesto) — nunca `200`. |
| ☐ | Tarea de fotos con secreto: `curl -fsS -H "Authorization: Bearer <CRON_SECRET>" https://<dominio>/api/cron/clock-photos` (desde la terminal de Luis, sin pegar el secreto en ningún otro lado) | `{"ok":true,"expired":0,...}`. Y en *Settings > Cron Jobs* aparece la tarea. |

## 8. Seed de producción (negocio, dueña, mesas, catálogo)

Crea el negocio real **sin** usuarios de prueba, PIN, propinas, checador ni ventas (`PILOTO.md` 2.3). Se corre desde la computadora de Luis, **primero contra staging**. Mary escribe su propia contraseña en la terminal (o la elige ella en el gestor); nadie más la conoce y no se guarda en archivos.

En PowerShell (las variables solo viven en esa ventana; cerrarla al terminar):

```powershell
$env:NEXT_PUBLIC_SUPABASE_URL = "https://<ref>.supabase.co"
$env:NEXT_PUBLIC_SUPABASE_ANON_KEY = "<anon>"
$env:SUPABASE_SERVICE_ROLE_KEY = "<service_role>"        # pegar desde el gestor
$env:SEED_PROD_ORG_NAME = "Mary Kekas"
$env:SEED_PROD_BRANCH_NAME = "Matriz"
$env:SEED_PROD_TIMEZONE = "America/Cancun"
$env:SEED_PROD_OWNER_NAME = "Mary"
$env:SEED_PROD_OWNER_EMAIL = "<correo real de Mary>"
# La escribe Mary sin que se vea en pantalla ni quede en el historial; mínimo 12 caracteres, variada.
$s = Read-Host "Contraseña de Mary" -AsSecureString
$env:SEED_PROD_OWNER_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
$env:SEED_PROD_TABLES = "Mesa 1,Mesa 2,Mesa 3,Mesa 4,Mesa 5,Mesa 6,Barra"

npm run seed:produccion -- --simular --catalogo=marykekas         # valida y muestra el plan; no escribe
npm run seed:produccion -- --catalogo=marykekas --confirmo=<ref>.supabase.co

Remove-Item Env:SEED_PROD_OWNER_PASSWORD, Env:SUPABASE_SERVICE_ROLE_KEY; Remove-Variable s
```

- `--confirmo=` debe ser **exactamente** el host de `NEXT_PUBLIC_SUPABASE_URL`; si no, el script se niega. Así no se siembra producción creyendo que es staging.
- `--catalogo=vacio` (por omisión) deja el catálogo para capturarlo en pantallas. `--fotos` baja las fotos de marykekas.com: solo si Mary autorizó usarlas.
- Se niega con correos de prueba (`.test`, `.local`, `example.com`…) y con contraseñas débiles o conocidas; nunca imprime la contraseña ni las claves.
- Es idempotente: volver a correrlo no duplica nada ni deshace ediciones de Mary. Si la cuenta de Mary ya existía (por ejemplo, se registró en `/register`), no cambia su contraseña: hay que usar la misma.
- Al terminar imprime qué creó. Revisar en el panel de Supabase (*Authentication > Users*) que **no** hay ningún correo `@marykekas.test` (`PILOTO.md` 2.4).

Después, Mary entra con su correo y da de alta en las pantallas a su personal, los PIN, las propinas, la impresión y el checador (`PILOTO.md` 2.1).

## 9. Primer vínculo de equipos

Las cookies de vinculación son por equipo y por sitio: se vinculan **en el dominio de producción**, nunca se copian. Detalle y criterios en `PILOTO.md` 1.1.

1. En la computadora de caja, Mary entra con su correo en `https://<dominio>`.
2. Inicio > *Vincular esta computadora como caja*: nombre ("Caja 1") y sucursal. La sesión de dueña se cierra y queda el teclado de PIN.
3. Igual con la tableta de cocina ("Cocina") y la del checador ("Checador").
4. En *Dispositivos* aparecen los tres con su nombre.

## 10. Prueba de logo SVG y foto

Confirma que el runtime de Vercel tiene `sharp` y puede lanzar el proceso que rasteriza SVG (`PILOTO.md` 3.1 y 3.9):

| ☐ | Prueba | Éxito |
|---|---|---|
| ☐ | *Mi negocio*: subir un logo **SVG** | Se ve en la pantalla de PIN y en el ticket de prueba. Si falla solo el SVG (PNG sí funciona), el runtime no deja lanzar procesos: anotarlo y usar PNG. |
| ☐ | *Mi negocio*: subir un logo PNG | Se ve igual. |
| ☐ | *Catálogo*: foto de un producto (JPG de 2 a 5 MB) | Se guarda como WebP y se ve en la caja. |
| ☐ | *Checador*: checada con foto en la tableta (`PILOTO.md` 1.3) | La foto aparece en *Equipo > Checadas*. |

## 11. Respaldo semanal (`PILOTO.md` 3.5)

Además de los respaldos automáticos del plan de Supabase, uno **propio** cada semana, guardado fuera de Supabase y de Vercel (disco cifrado o almacenamiento del negocio). Con el proyecto vinculado (`supabase link`):

```sh
npx supabase db dump --remote -f respaldo-AAAA-MM-DD-roles.sql --role-only
npx supabase db dump --remote -f respaldo-AAAA-MM-DD-esquema.sql
npx supabase db dump --remote -f respaldo-AAAA-MM-DD-datos.sql --data-only --use-copy
```

(`--remote` = el proyecto vinculado; sin él, el CLI 3.x vuelca la base local.)

- Los archivos de los buckets (fotos del catálogo, logos, fotos del checador) **no** vienen en el volcado. Decidir si se respaldan aparte (el CLI tiene `supabase storage cp` en modo experimental); las fotos del checador se borran solas al mes + 10 días, así que respaldarlas alarga su retención: mejor no.
- **Probar la restauración** en el proyecto de staging antes de abrir (un respaldo que nunca se restauró no es un respaldo).
- El volcado contiene datos personales y hashes de PIN: guardarlo cifrado y con acceso solo de Luis y Mary.

## 12. Después del despliegue

| ☐ | Qué |
|---|---|
| ☐ | Pruebas con equipo real del primer día (`PILOTO.md` sección 1). |
| ☐ | Criterios de "listo para piloto" (`PILOTO.md` 4.1). |
| ☐ | Al día siguiente: en Vercel > *Cron Jobs* / *Logs*, la corrida de `/api/cron/clock-photos` respondió 200. |
| ☐ | Anotar en `docs/HISTORIAL.md` la fecha del despliegue y la última migración aplicada. |
