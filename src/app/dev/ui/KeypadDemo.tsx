"use client";

import { useState } from "react";
import { Keypad } from "@/components/ui/Keypad";
import { quickAmounts } from "@/lib/design/keypad";

// Solo para la página de muestra de desarrollo (los textos reales irán en es/en json).
export default function KeypadDemo() {
  const [v, setV] = useState("");
  return (
    <div className="flex max-w-xs flex-col gap-2">
      <p className="tnum rounded-lg bg-surface-2 p-3 text-right text-3xl font-semibold">{v || "0"}</p>
      <Keypad
        value={v}
        onChange={setV}
        maxLen={9}
        labels={{ back: "Borrar", clear: "Limpiar", dot: "Punto decimal", key: (k) => k }}
        quick={quickAmounts(87)}
        onQuick={(n) => setV(String(n))}
      />
    </div>
  );
}
