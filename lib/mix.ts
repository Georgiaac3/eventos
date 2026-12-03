import type { FeedItem } from "./api";

/** Points an event loses for each event its type (professional / personal) is already ahead of the user's mix. */
export const MIX_PENALTY = 10;

/**
 * Re-orders a priority-sorted list so it follows the user's professional/personal mix on average, without forcing an
 * exact split: events are placed best first, but while one type is ahead of its share, its next events lose
 * MIX_PENALTY points per event it's ahead. A clearly stronger event still wins its place.
 * `mix` is the professional share, 0–100 (the profile's professionalMix). Within each type the order is unchanged.
 */
export function balanceMix(items: FeedItem[], mix: number): FeedItem[] {
  const share = Math.min(100, Math.max(0, mix)) / 100;
  const isPro = (r: FeedItem) => r.event.category !== "personal";
  const pro = items.filter(isPro);
  const pers = items.filter((r) => !isPro(r));
  const index = new Map(items.map((r, i) => [r, i]));
  const prio = (r: FeedItem) => r.priority ?? r.score;
  const out: FeedItem[] = [];
  let i = 0, j = 0;
  while (i < pro.length || j < pers.length) {
    const n = out.length;
    const proAhead = Math.max(0, i - share * n); // i = professional events placed so far
    const persAhead = Math.max(0, j - (1 - share) * n);
    if (j >= pers.length) { out.push(pro[i++]); continue; }
    if (i >= pro.length) { out.push(pers[j++]); continue; }
    const a = prio(pro[i]) - MIX_PENALTY * proAhead;
    const b = prio(pers[j]) - MIX_PENALTY * persAhead;
    // Ties keep the original order (priority, then soonest).
    if (a > b || (a === b && index.get(pro[i])! < index.get(pers[j])!)) out.push(pro[i++]);
    else out.push(pers[j++]);
  }
  return out;
}
