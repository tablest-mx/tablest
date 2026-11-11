# Recorrido manual del Bloque 2 (catálogo)

Fecha: 2026-11-11. Rama `bloque-2`. App local (`npm run dev`) contra Supabase local, en el navegador integrado, con el dueño de prueba del script de datos (`owner@marykekas.test`, valores de ejemplo de `scripts/seed/seed.env.example`). Todo lo creado para la prueba (grupo "Prueba", cajero, negocio "Negocio de prueba 2" y su dueño) se borró al final; los precios y fotos de Mary Kekas quedaron como en el seed.

Método: se leyó el texto y el árbol de accesibilidad de cada pantalla; los clics y campos se llenaron con las herramientas del navegador. La subida de fotos se hizo con un archivo generado en la propia página (canvas con ruido, JPEG) e inyectado en el campo de archivo, porque el navegador integrado no abre el selector de archivos.

## Resultado

| # | Prueba | Resultado | Qué se vio |
|---|--------|-----------|------------|
| 1 | Entrar como dueño; /dashboard con enlace a Catálogo; /catalog; 4 categorías con foto; 5 pestañas | PASS | Enlace "Catálogo" en el inicio. /catalog con lista de pasos (todo "Hecho") y "Tu catálogo está listo". Las 4 categorías con foto (3 de 690 px y 1 de 380 px). Las 5 pestañas son enlaces activos. |
| 2 | Productos: lista, búsqueda, cuadrícula, cambio de precio | PASS (con observaciones) | Lista por categoría con miniaturas de 800 px; bebidas $35.00; búsqueda "sop" deja solo Sope. Quesadilla: Guisado 55/50/45/40 y Guisado extra 25/20/15/10. Verde 41.00 → "Precios guardados." visible y valor 41.00 en base y en pantalla; restaurado a 40.00. Observación A y B abajo. |
| 3 | Aviso `deactivated` | PASS | Con Tostada activa se ligó un grupo con una sección sin precio: se desactivó y la alerta "El producto se desactivó porque el grupo que agregaste tiene secciones sin precio…" sigue visible tras guardar. Activar con la sección sin precio se rechaza: "No se puede activar Tostada: faltan precios en S1." Limpiado. Observación C. |
| 4 | Copiar precios | PASS | Quesadilla → Tostada: "8 precios copiados; los precios que el otro producto no tiene se conservan." (el precio de la sección extra, que Quesadilla no tiene, quedó sin tocar). |
| 5 | Opciones | PASS | Guisado: 4 secciones, 15 opciones (2+3+3+7), nota "El precio lo define cada producto por sección." Crear una sección en un grupo usado por un producto activo: "1 producto se desactivó porque le falta el precio de la nueva sección." |
| 6 | Promociones | PASS | Se listan "3x2 en pambazos tradicionales" ("3x2 · Mié y Jue") y "3x$100 en quesadillas sección verde" ("3 por $100.00 · Mar y Mié"). Cambiar días y guardar: "Cambios guardados." Sin ningún día: "Elige al menos un día de la semana." Horas invertidas (20:00 a 10:00): "Pon las dos horas, o ninguna, y la primera debe ser anterior a la segunda." Precio "1e3": se rechaza con "Revisa las cantidades y el precio…". Restaurada (días Mié y Jue, sin horario). |
| 7 | Imágenes | PASS | JPEG de 4.58 MB pasó por la acción de servidor (límite 6 MB). El objeto guardado es WebP de 800x800. Archivo de 5.3 MB: "La foto pesa más de 5 MB."; texto renombrado .jpg: "No se aceptó el archivo…"; ambos dejaron la foto intacta. Reemplazar la foto borró el archivo anterior (Storage sin huérfanos) y "Quitar foto" borró el último; el producto quedó sin foto como en el seed. |
| 8 | Idioma y tema | PASS | En inglés: sin claves crudas en /catalog, productos, ficha de producto, categorías, opciones, impuestos, promociones (lista, edición, nueva), inicio y permisos; es.json y en.json con 458 claves cada uno. Tema oscuro activo en todas. Con 375 px de ancho: sin desplazamiento horizontal en las 10 pantallas medidas. Revisión visual solo de la lista de productos (móvil, oscuro, inglés): sin texto cortado. |
| 9 | Control de acceso | PASS (con observación D) | Cajero de Mary Kekas: el inicio no muestra "Catálogo"; /catalog y todas sus subrutas muestran "No tienes permiso para administrar el catálogo de este negocio." /settings/permissions (dueño) muestra "Administrar el catálogo" traducido. |
| 10 | Negocio nuevo desde cero | PASS | Registro de "Negocio de prueba 2": /catalog con lista de pasos "Pendiente". Se creó categoría Postres, grupo Sabor con sección Chico y opción Fresa, producto Helado (base $20.00), ligado el grupo (se desactivó solo), precio de la sección 25.00 y se activó: la lista pasó a "Hecho" en categorías, opciones y productos, promociones sigue "Pendiente". Aislamiento: con `?org=` de Mary Kekas se sigue viendo solo el negocio nuevo, y los ID de producto y promoción de Mary Kekas responden 404. |

## Hallazgos (ningún bloqueo)

No se encontraron fallos. Observaciones menores, para decidir:

- A. (CORREGIDO en 1965137) El rango de precio de una lista mezcla grupos: Quesadilla muestra "$10.00 a $55.00" porque incluye los precios de "Guisado extra" (un añadido) además de los de "Guisado". Es coherente con `priceLabel` (`src/lib/catalog/product-ui.ts`) pero puede confundir; el mínimo real para pedir una quesadilla es $40.00.
- B. El cambio Verde 41.00 no se puede ver en la lista porque no cambia el mínimo ni el máximo; se verificó en la base y al recargar la ficha.
- C. (CORREGIDO en 1965137) En la ficha de producto, la alerta "El producto se desactivó…" no se quita al volver a activar el producto o al guardar otra cosa (queda junto a "Precios guardados."); es engañosa. Origen probable: el estado de aviso del componente de grupos de la ficha (`src/app/catalog/products/_components`).
- D. Un cajero ve en el inicio los enlaces "Empleados" y "Permisos por puesto" (del Bloque 1; sus pantallas deben negarle el acceso). Las pestañas de Catálogo también se dibujan en la pantalla de "sin permiso".
- E. (CORREGIDO en 1965137) La lista de "Copiar precios de otro producto" incluye productos sin secciones (las bebidas).
- F. La primera pulsación tras abrir una página falla a veces en el navegador integrado ("el tab no se ha dibujado"); es del entorno de prueba, no de la app.

## No probado

- Subida de una foto mayor de 6 MB (el servidor la cortaría por el límite de acciones; el cliente ya la rechaza desde 5 MB, probado con 5.3 MB).
- Crear una promoción nueva con "Guardar" (solo se editaron las sembradas; /catalog/promotions/new se carga sin claves crudas).
- Edición de impuestos y de categorías (ocultar, renombrar, ordenar) más allá de crear una categoría y verlas en pantalla.
- Un cajero con la llave de API directa contra el servidor (lo cubren las pruebas de base de datos).
- Navegadores distintos del integrado; tema oscuro con captura de pantalla de todas las pantallas.

## Verificación automática al cierre

- `npm run build`: sin errores. `npm run lint`: sin errores.
- `npm test` (dos corridas): 38 archivos pasan; 1199 pruebas pasan, 51 omitidas (1250). (Incluye 2 pruebas nuevas de que `image_path` solo lo escribe el flujo de imagen.)

## AVISO: correcciones A, C y E sin re-verificar en navegador

Las correcciones A, C y E se verificaron SOLO con pruebas automáticas y compilación; NO se volvieron a revisar en el navegador. Revisar a mano la próxima vez:

- [ ] A: la Quesadilla muestra el rango $40.00–$55.00 en `/catalog/products` para el negocio sembrado.
- [ ] C: el aviso "se desactivó" desaparece al reactivar.
- [ ] E: la lista de origen de "copiar precios" excluye las bebidas.
