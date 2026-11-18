# Prueba de la cámara del checador con HTTPS en la tableta

La cámara del checador (`src/app/checador/_components/CameraCapture.tsx`) usa `getUserMedia`, que los navegadores
solo permiten en un contexto seguro (HTTPS o `localhost`). Desde una tableta, `http://192.168.x.x:3000` NO es seguro:
la cámara fallará y el checador seguirá funcionando sin foto (comportamiento esperado, no es un error).

Estado: **no probado en la tableta real** (preparado el 2026-11-17; falta que Luis lo haga con la tableta de Mary).

## Qué se verificó ya
- La app no usa el cliente de Supabase del navegador (`src/lib/supabase/client.ts` no se importa en ningún lado):
  todo pasa por el servidor. La tableta solo necesita llegar al servidor de la app, no a Supabase.
- `npm run dev:https` arranca el servidor de desarrollo con certificado autofirmado (`--experimental-https`).

## Pasos (tableta y computadora en la misma red wifi)
1. En la computadora: `npm run dev:https` (la primera vez genera el certificado; acepta si el sistema lo pide).
2. Averigua la IP de la computadora (`ipconfig`, línea IPv4; p. ej. 192.168.0.192).
3. En la tableta abre `https://<IP>:3000/checador`. El navegador avisará que el certificado no es de confianza:
   elige "Avanzado" y "Continuar". (El certificado generado es para `localhost`; el aviso es normal.)
4. Vincula la tableta y entra al checador; toca para dar permiso de cámara cuando lo pida.
5. Revisa: ¿aparece la vista de la cámara? ¿se toma la foto al checar? ¿se guarda en la checada?

## Si la cámara no arranca con el aviso del certificado
Algunos navegadores no tratan como seguro un sitio con certificado aceptado a mano. Opciones, de más simple a menos:
- **Túnel HTTPS** (certificado real, sin avisos): `cloudflared tunnel --url http://localhost:3000` (o `ngrok http 3000`);
  abre en la tableta la URL `https://...` que imprime. Es temporal: solo para la prueba.
- **Chrome en Android:** `chrome://flags/#unsafely-treat-insecure-origin-as-secure`, agrega `http://<IP>:3000` y reinicia.
  Solo para pruebas; no usar en la tableta de producción.

## Para producción
La tableta debe usar el dominio real con HTTPS válido (el hosting final lo da de serie). Entonces la cámara funciona sin
avisos. Pendiente en `docs/PRE_PRODUCCION.md`: confirmar permisos de cámara y retención de fotos.

## Qué anotar al probar
Modelo de tableta y navegador, si salió el aviso de certificado, si la cámara abrió, tiempo de la foto y cualquier error.
