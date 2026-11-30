# Recorrido: Inventario, Etapa 1 (costeo)

Rama `inventario` (sin fusionar). Reglas y alcance en `docs/INVENTARIO.md`. Recorrido del 2026-11-30 en el navegador, contra Supabase **local** con `npm run dev` y el seed de desarrollo (`npm run seed:marykekas`), con el dueño de prueba (`docs/USUARIOS_DE_PRUEBA.md`).

## Verificado en navegador

- **Insumos** (`/inventario/insumos`): 25 insumos de ejemplo con precio por presentación y fecha; "↑ 21 %" en aguacate. Cotizar aceite de $42.00 a $56.00 por litro muestra "Nuevo costo: $56.00 por litro. ↑ 33 %. Antes: $42.00." y la lista se actualiza.
- **Recetas** (`/inventario/recetas`): huecos (solo las 3 bebidas sin receta); receta base del Pambazo; "Capturar por olla" con 3 kg y 60 porciones muestra "= 50 g por porción"; "Copiar al 50 %" del guisado Pollo asado llena el extra con 40 g y avisa "Copiado al 50 %. Revisa las cantidades y guarda." (no se guardó).
- **Costos y márgenes** (`/inventario/costos`): semáforo Cumple / Cerca / Fuera de meta por platillo y guisado; extras y complementos aparte (aguacate con margen bajo); precio sugerido por producto y sección con el guisado más caro, el promedio y los guisados que ya no caben; 3 filas con "Falta receta" (bebidas) fuera del semáforo y el aviso de costo incompleto; la nota "no incluye promociones"; "Si sube un insumo" lista 75 platillos para el aceite. Cambiar la meta general de 35 a 45 y guardar se conserva al recargar.
- **375 px**: las tres pantallas sin desborde horizontal de la página (`scrollWidth` 375). Las tablas de costos se desplazan dentro de su contenedor.
- **Consola**: sin errores.

## Hallazgos (cosméticos, sin corregir)

1. A 800 px de ancho, los marcadores de "Crudo de la olla (kg)" y "Porciones que rinde" y "Usa la general" salen cortados dentro de campos angostos (los campos siguen siendo usables).
2. Los títulos de grupo en "Por opción" repiten el nombre: "Guisado (Guisado)", "Guisado extra (Guisado extra)" (nombre del grupo + su función).
3. En 375 px la tabla de costos obliga a desplazarse de lado para ver Costo, Margen y Semáforo.

## NO verificado

- Cuentas de gerente o con solo `inventory.view` en navegador (solo pruebas automáticas); cuentas de PIN rechazadas en navegador.
- Tema oscuro, 320 px y tableta.
- Guardar recetas desde la pantalla en el recorrido (solo se vio el llenado del borrador).
- Con datos reales de Mary Kekas: todo lo de la pantalla son ejemplos (ver "Qué falta" en `docs/INVENTARIO.md`).
