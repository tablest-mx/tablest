# Seguridad del proyecto Supabase alojado (lo que configura Luis, no el código)

Hallazgos A1 y M3 de la auditoría del 2026-11-30: en el Supabase local el registro es abierto, sin confirmación de correo, sin CAPTCHA y sin límites efectivos (25 altas seguidas con sesión inmediata; 30 intentos de login en paralelo sin 429). **No pude ver la configuración del proyecto alojado** (`tablest-mx`): revisa cada punto en el panel y marca lo que ya esté bien.

Panel: https://supabase.com/dashboard → proyecto `tablest-mx`. Las rutas del menú pueden variar un poco con la versión del panel.

## Antes de abrir la plataforma al público
1. **Confirmación de correo** (Authentication → Sign In / Providers → Email → "Confirm email": activado). Requiere un SMTP propio (p. ej. Resend) porque el correo integrado manda unos 2 por hora. Ojo: los empleados con PIN usan correos internos `@staff.invalid`, que no reciben correo; deben seguir creándose por el servidor con el correo ya confirmado, y hay que **probarlo** después de activar la confirmación (alta de un empleado con PIN y entrada a la caja). Es lo pendiente del "Send-Email hook".
2. **Límites de tasa** (Authentication → Rate Limits): reduce altas/inicios de sesión por hora y por IP a valores razonables para un restaurante (p. ej. inicios de sesión 30 por 5 minutos por IP; altas 10 por hora por IP). Anota los valores finales aquí.
3. **CAPTCHA** (Authentication → Attack Protection): activa Cloudflare Turnstile o hCaptcha. **Requiere cambio de código**: el formulario de registro/login debe enviar `captchaToken`. Hasta entonces no actives la opción o se rompe el acceso. Pídeme "integra el CAPTCHA" y lo hago.
4. **Política de contraseñas** (Authentication → Sign In / Providers → Email): mínimo 10 caracteres.
5. **Duración de la sesión** (solo plan Pro: Authentication → Sessions): caducidad y tiempo de inactividad acordes a una caja (p. ej. 12 h de inactividad para el dueño).
6. **Registro abierto**: si solo quieres que se registren tus clientes, deja el registro abierto SOLO con (1) y (3) activos, o crea los negocios tú y desactiva "Allow new users to sign up".
7. **Claves**: la `service_role` solo vive en Vercel (variable de servidor) y en tu terminal para el seed; nunca en `NEXT_PUBLIC_*`. Si alguna vez se pegó en un chat, rótala (Settings → API).

## Verificación sugerida (cuando termines)
- Crear 5 cuentas seguidas desde la pantalla de registro: debe pedir confirmación y frenar.
- Registrar un correo que ya existe: la respuesta no debe revelar que existe.
- Entrar a la caja con un empleado con PIN después de activar la confirmación.
