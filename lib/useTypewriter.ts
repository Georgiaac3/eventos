"use client";

import { useEffect, useRef, useState } from "react";

// About one word per tick (~30 words a second) while the text keeps up; when a big batch arrives, a few words per tick,
// so a 200-word answer that lands all at once is typed out in about 4 seconds and never lags far behind.
const TICK_MS = 30;
const CATCH_UP_TICKS = 60;

/** How many characters of `a` and `b` match from the start. */
function commonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/**
 * Reveals `target` a few words at a time, at a steady pace, as it grows. Streamed text arrives in bursts (the gateway
 * sends it in batches), and this turns those bursts into words appearing one by one. When `target` is replaced by
 * something else (e.g. cleared), it continues from where the two still agree. With reduced motion, shows it all at once.
 */
export function useTypewriter(target: string): string {
  const [len, setLen] = useState(0);
  const [prev, setPrev] = useState(target);
  const reduce = useRef(false);

  useEffect(() => {
    reduce.current = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  }, []);

  // New text: keep what's already on screen only as far as it still matches (React's "adjust state when a prop
  // changes" pattern, done during render).
  if (prev !== target) {
    setPrev(target);
    const keep = commonPrefix(prev.slice(0, len), target);
    if (keep < len) setLen(keep);
  }

  useEffect(() => {
    if (reduce.current) {
      setLen(target.length);
      return;
    }
    if (len >= target.length) return;
    const t = setTimeout(() => {
      const rest = target.slice(len);
      const words = rest.match(/\S+\s*/g) ?? [rest];
      const step = Math.max(1, Math.ceil(words.length / CATCH_UP_TICKS));
      const lead = rest.length - rest.trimStart().length; // whitespace before the next word
      setLen(len + lead + words.slice(0, step).join("").length);
    }, TICK_MS);
    return () => clearTimeout(t);
  }, [target, len]);

  return target.slice(0, Math.min(len, target.length));
}
