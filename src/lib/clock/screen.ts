// Qué pantalla muestra /checador (lógica pura, sin servidor). El checador está pensado para
// quedarse desatendido en la tableta compartida: NUNCA debe convivir con una sesión abierta de
// dueño, gerente o cajero, porque cualquiera podría ir "atrás" y operar con esa sesión
// (revisión final del Bloque 4, I1). Con sesión no se muestra el teclado: se pide cerrarla.

export type ClockScreen = "no_device" | "invalid_link" | "signed_in" | "pad";

export function clockScreen(input: {
  hasDevice: boolean;
  timezone: string | null;
  signedIn: boolean;
}): ClockScreen {
  if (!input.hasDevice) return "no_device";
  if (!input.timezone) return "invalid_link";
  if (input.signedIn) return "signed_in";
  return "pad";
}
