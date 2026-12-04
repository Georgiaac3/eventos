/** Price filter for the feed. Prices arrive as "Free", "$23.18", "$0–$54.13", or nothing at all (most Sloan, Harvard
 * and Partiful events list none; they're almost always free). */

export const PRICE_MAX = 200; // the slider's top; at the top it means "and up"
export const PRICE_STEP = 5;

export type PriceFilter = { mode: "any" } | { mode: "free" } | { mode: "range"; min: number; max: number };

/** The cheapest ticket in dollars; null when no price is listed. */
export function cheapest(price: string | null | undefined): number | null {
  if (!price?.trim()) return null;
  if (/free/i.test(price)) return 0;
  const n = price.match(/\d[\d,]*(?:\.\d+)?/);
  return n ? Number(n[0].replace(/,/g, "")) : null;
}

/** Free: marked free, has a free ticket ("$0–…"), or lists no price. Range: the cheapest ticket is in it (events with no
 * price count as $0). */
export function matchesPrice(price: string | null | undefined, f: PriceFilter): boolean {
  if (f.mode === "any") return true;
  const c = cheapest(price) ?? 0;
  if (f.mode === "free") return c === 0;
  return c >= f.min && (f.max >= PRICE_MAX || c <= f.max);
}

export const money = (n: number) => (n >= PRICE_MAX ? `$${PRICE_MAX}+` : `$${n}`);
