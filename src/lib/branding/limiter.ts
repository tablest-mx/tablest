/**
 * Semáforo mínimo: como mucho `max` trabajos a la vez; los demás esperan su turno en orden de
 * llegada. Un trabajo que falla libera su lugar igual. Lo usa el servicio para que varias subidas
 * de logo simultáneas no multipliquen el uso de CPU y memoria del procesamiento de imágenes.
 */
export function createLimiter(max: number) {
  const limit = Math.max(1, Math.floor(max));
  let active = 0;
  const queue: (() => void)[] = [];
  return async function run<T>(job: () => Promise<T>): Promise<T> {
    // El lugar se entrega directo al siguiente en la fila (sin bajar `active`): nadie se cuela.
    if (active >= limit) await new Promise<void>((resolve) => queue.push(resolve));
    else active++;
    try {
      return await job();
    } finally {
      const next = queue.shift();
      if (next) next();
      else active--;
    }
  };
}
