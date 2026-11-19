# Guía de diseño — Estilo A (Loyverse) con la sobriedad de Kyte

Fecha: 2026-11-17 · Decisión del Sr Wayne: base = estilo A de las maquetas; refinado con el minimalismo de Kyte.
Fuente de Kyte: medición directa (estilos calculados) de kyteapp.com/es/punto-de-venta-para-restaurantes. Solo se toman principios y proporciones, no marca, logo ni fuente propietaria.

## Qué tiene Kyte que queremos
- **Fondo blanco y superficies gris frío muy claro** (#F3F4F7) en tarjetas, sin sombras ni bordes pesados: la jerarquía la da el espacio, no el adorno.
- **Un solo color de acento** (verde azulado) usado solo en acciones primarias; el resto es tinta casi negra (#15181E) y grises azulados.
- **Una sola familia tipográfica** (Graphik, sin serifas), pesos 400/500/600; títulos 600, botones 500.
- **Esquinas suaves y consistentes:** 8 px en botones y controles, 12 px en tarjetas.
- **Mucho aire:** tarjetas con 16–24 px de relleno; textos cortos; una sola idea por bloque.
- **Segmentados y chips discretos** (fondo gris, borde 1 px al 12 % de tinta) en lugar de pestañas pesadas.

## Qué conservamos del estilo A (Loyverse)
Rejilla de productos con foto y nombre, panel de Ticket a la derecha, botones grandes GUARDAR y COBRAR, teclado numérico con montos rápidos, mosaicos de mesas. Es lo que el operador ya reconoce y lo que se maneja bien de pie y con prisa.

## Tokens propuestos (claro)
| Token | Valor | Uso |
|---|---|---|
| `--ink` | #15181E | texto principal |
| `--ink-2` | #475366 | texto secundario |
| `--ink-3` | #58677E | etiquetas, ayudas |
| `--surface` | #FFFFFF | fondo de página |
| `--surface-2` | #F3F4F7 | tarjetas, paneles, campos |
| `--line` | rgba(21,24,30,.12) | bordes 1 px |
| `--accent` | #186D5A | botón primario (texto blanco: contraste ≈ 6:1) |
| `--accent-bright` | #2DD2AD | logo, resaltados, iconos; **nunca como fondo con texto blanco** (contraste ≈ 1.8:1) |
| `--warn` | #F49C0B | avisos, retardos, pendientes |
| `--danger` | rojo sobrio a definir | anular, borrar |
| `--radius-ctl` / `--radius-card` | 8 px / 12 px | |

Oscuro: invertir a fondo ≈ #0F1216, tarjetas ≈ #1A1F26, tinta #E8EBF0, acento #2DD2AD con texto #0F1216. Siempre claro/oscuro por `prefers-color-scheme` y el botón de tema existente.

## Reglas que Kyte no cubre y nosotros sí
- **Botones táctiles ≥ 44 px** (en caja primarios de 56 px); Kyte es web de marketing, nosotros somos un mostrador.
- **Tipografía:** Graphik es de pago; usar **Inter** (gratuita) o la del sistema como respaldo. Números tabulares en importes.
- **Cobrar y Guardar** siguen siendo los botones más grandes de la pantalla; los importes en peso 600 y tamaño grande.
- Textos solo en es/en json; 375 px sin desplazamiento horizontal; `role="alert"` en errores.
- Fotos de producto reales cuando existan; mientras tanto, mosaico gris con inicial (no emojis).

## Pantallas de acceso (login, registro, PIN de caja, checador)
Una sola tarjeta `rounded-xl bg-surface-2 p-5`, centrada, `max-w-[380px]` (clase `authCard` en `src/components/ui/classes.ts`); maqueta: `mockups/estilo-d/login.html`.
- **Nombres** como chips (`btn`, y `btnOn` si está seleccionado) con `break-words`; nunca desbordan a 320 px.
- **Indicador de PIN:** puntos de 16 px (`PinDots`), llenos o vacíos; el estado se anuncia con texto solo para lector de pantalla ("Sin dígitos" / n dígitos).
- **Teclas:** `min-h-14`, `rounded-lg`, `bg-surface`, `border-line-strong`, `tnum`, 22 px (`authKey`; Borrar/Limpiar `authKeyFn`).
- **Entrar/Registrar:** primario `min-h-14 text-base` a ancho completo (`authSubmit`).
- **Errores:** `errorBox` (fondo `danger-bg`, `rounded-lg`), siempre con `role="alert"`.

## Logo del restaurante
Siempre dentro de un contenedor `rounded-lg bg-logo-bg p-1` (token `logo-bg`: blanco en los dos temas), como el logo de la plataforma: un logo oscuro con transparencia no desaparece en el tema oscuro. Junto al nombre en texto es decorativo (`alt=""`); solo en la vista previa del formulario lleva `alt` con el nombre.

## Siguiente paso
Rehacer las 5 pantallas del estilo A con estos tokens como **estilo D (A + Kyte)** y, con su visto bueno, pasar al sistema de diseño real (variables CSS en Tailwind + componentes base).
