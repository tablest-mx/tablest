// Un requestId por clic de "Reimprimir ronda": si la llamada falla y se vuelve a pulsar, se reutiliza
// el mismo id (la base no crea otro trabajo); al confirmarse, el siguiente clic es una reimpresión nueva.

export function createReprintRequests(newId: () => string) {
  const pending = new Map<number, string>();
  return {
    take(round: number): string {
      let id = pending.get(round);
      if (id === undefined) {
        id = newId();
        pending.set(round, id);
      }
      return id;
    },
    settle(round: number): void {
      pending.delete(round);
    },
  };
}
