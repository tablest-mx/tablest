# Clientes y recompensas — diseño

Fecha: 2026-11-30 · Estado: aprobado por Luis en conversación; pendiente su revisión de este documento.
Insumos: `recon-clientes.md`, `investigacion-lealtad-mercado.md`, `investigacion-lealtad-fiscal-privacidad.md`, `diseno-tecnico-recompensas.md` (carpeta de notas de la sesión).

## 1. Objetivo

Que un negocio premie a sus clientes frecuentes con sellos ("junta N y lleva una pieza gratis") y que la caja identifique al cliente rápido. **Principio rector: sencillo, y el dueño decide la promoción y lo que regala.** Nada de reglas fijas en el código: todo sale de la configuración del programa.

## 2. Configuración que decide el dueño (pantalla `/clientes/programa`)

- Programa encendido/apagado (interruptor general).
- **Sellos requeridos** para un premio (por defecto 10).
- **Qué suma sello:** productos o categorías elegibles (selector igual al de promociones).
- **Qué se regala:** productos o categorías canjeables (puede ser distinto de lo que suma) y **quién elige la pieza**: el cajero, entre las canjeables.
- **Tope de precio** de la pieza gratis (opcional); si la pieza cuesta más, el cliente paga la diferencia.
- Máximo de premios por cuenta (por defecto 1) y máximo de sellos por venta (por defecto 10).
- Vigencia de los sellos (por defecto sin vencimiento; si se pone, se anuncia en el aviso).
- Reglas por defecto, editables: las piezas con promoción (3x2) sí suman; la pieza gratis no suma sello; los sellos de la venta en curso no sirven para canjear en ella.

## 3. Reglas de negocio

- **Sellos:** 1 por pieza elegible pagada, se acreditan al cobrar, nunca antes.
- **Canje:** el cajero con permiso `reward.redeem` marca una pieza canjeable de la cuenta como gratis; el importe es el precio de una pieza (base + opciones obligatorias; los extras se cobran), limitado por el tope. Se registra quién canjeó.
- **Reembolso total:** revierte los sellos ganados y devuelve los canjeados. Reembolso parcial no toca sellos. Cualquier otro caso: ajuste manual con PIN de gerente y motivo (`loyalty.adjust`).
- **Registro del premio en el ticket:** pieza a precio normal con 100 % de descuento (no línea a $0); conserva valor de referencia y encaja con el campo Descuento del CFDI futuro. Qué tratamiento fiscal dar lo decide el contador.
- Saldo negativo permitido solo por reversas; en pantalla se muestra 0.

## 4. Datos y seguridad (migración 0058 en adelante)

- Tablas nuevas: `customers`, `loyalty_programs`, `loyalty_targets`, `loyalty_ledger` (solo inserción, índices únicos para idempotencia), `loyalty_failures`; `customer_cards` en la etapa QR. FK compuesta `(org_id, customer_id)` en `orders` (`NOT VALID` y luego `VALIDATE`).
- Cliente = teléfono normalizado E.164 (único por negocio) + nombre de pila opcional + constancia de consentimiento (fecha, versión del aviso, quién). Nada más: sin correo, fecha de nacimiento ni dirección.
- Permisos nuevos: `customer.manage` (dueño/gerente: ver, editar, anonimizar, configurar), `reward.redeem` (cajero sí, mesero no), `loyalty.adjust` (con PIN de gerente). Cajero y mesero no pueden listar clientes: solo buscar uno por teléfono o tarjeta, con límite de intentos y bitácora (sin teléfono en claro). Teléfono enmascarado a cajeros.
- Toda escritura por funciones `security definer`; RLS por `org_id`; mismas pruebas de aislamiento y privilegios del proyecto.
- Acumulación por disparador al cerrar la cuenta (falla abierta + `loyalty_reconcile`); el descuento de sellos del canje falla cerrado. Orden de candados: turno → cuenta → folio → cliente.
- Antiabuso: tope de precio, solo canjeables, máximos por cuenta y por venta, registro de cajero, reporte de canjes por empleado, teléfonos del personal marcados, interruptor de apagado.
- Privacidad: aviso corto en caja con enlace/QR al integral (`docs/AVISO_PRIVACIDAD_CLIENTES.md`, pendiente de revisión de abogado/contador); anonimizar en vez de borrar; sin mensajes de marketing en el piloto.

## 5. Etapas (cada una entregable y con pruebas)

- **E1 — Clientes y sellos, sin tocar el dinero (0058).** Tablas, normalizador de teléfono, búsqueda/alta/vínculo a la cuenta abierta, acumulación al cobrar, reversa en reembolso total, configuración del programa, `/clientes` (lista, ficha con historial), línea "Sellos 7/10" en el recibo, permisos y menú. El canje en el piloto es manual: descuento con PIN de gerente más ajuste del libro.
- **E2 — Canje real (0059).** Fila `reward` en `order_adjustments`; paso nuevo en `_recalc_order` antes de las promociones; sin filas `reward` el cálculo es idéntico al actual (prueba diferencial contra una copia de 0026). Pruebas de propiedad con semilla fija. Cambio de `discountBase` y UI de canje. **Revisión independiente obligatoria.**
- **E3 — Tarjeta QR (0060).** Código opaco de 16 dígitos (15 + Luhn), solo se guarda su sha256, se muestra una vez; QR + Code128 en ticket o tarjetas PVC; lector USB como teclado en un solo campo (teléfono o tarjeta); reposición = baja y nueva tarjeta. Mary necesita comprar un lector 2D USB (≈ $800–1,200 MXN).
- **E4 — Derechos ARCO y retención.** Exportar/anonimizar, cron de inactividad (propuesto 24 meses, criterio nuestro, no legal), vencimiento opcional.

## 6. Despliegue

Primero la base (compatible con la app actual), luego la interfaz. Sin migraciones de bajada: se corrige hacia adelante o con el interruptor. Cada migración a producción solo con autorización explícita de Luis y respaldo/aviso previo. E2 se aplica fuera de horario.

## 7. Fuera de alcance

Puntos por peso, wallet digital, WhatsApp/SMS, correo, multi-sucursal con reglas distintas, CFDI (Bloque 3).

## 8. Pendientes de terceros

Redacción y revisión del aviso de privacidad (abogado/contador); tratamiento fiscal de la pieza gratis (contador); lector USB (Mary).
