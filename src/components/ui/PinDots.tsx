/** Indicador de PIN: círculos de 16 px (llenos = cifras escritas). El texto accesible lo pone quien lo usa. */
export default function PinDots({ filled, total = 6 }: { filled: number; total?: number }) {
  const count = Math.max(total, filled);
  return (
    <div aria-hidden className="flex justify-center gap-4 p-1">
      {Array.from({ length: count }, (_, i) => (
        <i
          key={i}
          className={`h-4 w-4 shrink-0 rounded-full border-[1.5px] ${i < filled ? "border-accent bg-accent" : "border-ink-3"}`}
        />
      ))}
    </div>
  );
}
