# Aviso de privacidad del checador (empleados)

Texto corto para entregar y firmar **antes de encender la cámara**. Sustituya los datos entre corchetes. Es un borrador: conviene que lo revise su contador o abogado.

---

**Aviso de privacidad para empleados — Checador**

**[Nombre del restaurante]**, con domicilio en [domicilio], es responsable de sus datos.

- **Qué guardamos:** su nombre, la fecha y hora de entrada y salida, y una foto que se toma al checar.
- **Para qué:** comprobar su asistencia y calcular horas, retardos y faltas. No se usa para otro fin.
- **Quién la ve:** solo el dueño y los gerentes autorizados.
- **Cuánto se guarda:** las fotos se conservan durante el mes en curso y 10 días más; después se borran. Los registros de horas se conservan según lo exija la ley laboral.
- **Sus derechos:** puede pedir acceso, corrección o eliminación de sus datos, o dejar de usar la foto, con [nombre y contacto del responsable].

Entiendo y acepto este aviso.

Nombre: ____________________  Firma: ____________________  Fecha: ____________

---

## Notas para quien configura (no se imprimen)

- **Plazo de las fotos:** el mes en curso y 10 días más (decisión de Luis, 2026-11-28), en la hora de la sucursal: las de noviembre se borran el 11 de diciembre. El borrado automático es la tarea diaria `/api/cron/clock-photos` (`docs/PILOTO.md`, 3.7); necesita `CRON_SECRET` en el hospedaje. Mientras no esté activa, las fotos se borran a mano con "Borrar foto".
- **Sin firma, sin cámara:** si algún empleado no firma, deje el permiso de cámara apagado; la checada funciona sin foto.
