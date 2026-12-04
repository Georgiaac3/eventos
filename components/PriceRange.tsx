"use client";

import { PRICE_MAX, PRICE_STEP, money } from "@/lib/price";

/** A slider with two handles (lowest and highest price), built from two range inputs on one track. */
export function PriceRange({ min, max, onChange }: { min: number; max: number; onChange: (min: number, max: number) => void }) {
  const pct = (n: number) => `${(n / PRICE_MAX) * 100}%`;
  return (
    <div className="price-range">
      <span className="price-label" aria-live="polite">{money(min)} – {money(max)}</span>
      <div className="dual" style={{ "--lo": pct(min), "--hi": pct(max) } as React.CSSProperties}>
        <input type="range" aria-label="Lowest price" min={0} max={PRICE_MAX} step={PRICE_STEP} value={min}
               onChange={(e) => onChange(Math.min(Number(e.target.value), max - PRICE_STEP), max)} />
        <input type="range" aria-label="Highest price" min={0} max={PRICE_MAX} step={PRICE_STEP} value={max}
               onChange={(e) => onChange(min, Math.max(Number(e.target.value), min + PRICE_STEP))} />
      </div>
    </div>
  );
}
