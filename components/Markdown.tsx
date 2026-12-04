/**
 * Tiny Markdown renderer for agent replies: paragraphs, "-"/"*"/"1." lists, **bold**, *italic*,
 * `code`, [text](url), [text](event:<id>) and bare URLs. Builds React elements (no innerHTML), so replies can't inject markup.
 */
import { Fragment, type ReactNode } from "react";

const INLINE = /(\*\*[^*]+\*\*|\[[^\]]+\]\(event:[^)\s]+\)|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s)]+|`[^`]+`|\*[^*\s][^*]*\*)/g;
const EVENT_LINK = /\[([^\]]+)\]\(event:([^)\s]+)\)/g;

/** Looks up an event the agent linked as [title](event:<id>); undefined when it isn't one we know. */
export type EventLookup = (id: string) => { url: string } | undefined;

/** Ids of the events a reply links to, in order, without repeats. */
export function linkedEventIds(text: string): string[] {
  return [...new Set([...text.matchAll(EVENT_LINK)].map((m) => m[2]))];
}

function inline(text: string, events?: EventLookup): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (!part) return null;
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={i}>{inline(part.slice(2, -2), events)}</strong>;
    if (part.startsWith("`") && part.endsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
    const evLink = part.match(/^\[([^\]]+)\]\(event:([^)\s]+)\)$/);
    if (evLink) {
      const ev = events?.(evLink[2]);
      // An id we don't know (or a made-up one) stays plain text rather than a broken link.
      return ev ? <a key={i} href={ev.url} target="_blank" rel="noreferrer">{evLink[1]}</a> : <Fragment key={i}>{evLink[1]}</Fragment>;
    }
    const link = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
    if (link) return <a key={i} href={link[2]} target="_blank" rel="noreferrer">{link[1]}</a>;
    if (/^https?:\/\//.test(part)) {
      const url = part.replace(/[.,;:!?]+$/, "");
      const label = url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
      return <Fragment key={i}><a href={url} target="_blank" rel="noreferrer">{label.length > 48 ? label.slice(0, 45) + "…" : label}</a>{part.slice(url.length)}</Fragment>;
    }
    if (part.length > 2 && part.startsWith("*") && part.endsWith("*")) return <em key={i}>{part.slice(1, -1)}</em>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

export function Markdown({ text, events }: { text: string; events?: EventLookup }) {
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];

  const flushPara = () => {
    if (para.length) blocks.push(<p key={blocks.length}>{inline(para.join(" "), events)}</p>);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((it, i) => <li key={i}>{inline(it, events)}</li>);
    blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
    list = null;
  };

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const bullet = line.match(/^[-*•]\s+(.*)$/);
    const num = line.match(/^\d+[.)]\s+(.*)$/);
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (bullet || num) {
      flushPara();
      const ordered = !!num;
      if (list && list.ordered !== ordered) flushList();
      if (!list) list = { ordered, items: [] };
      list.items.push((bullet ?? num)![1]);
    } else if (!line) {
      flushPara();
      flushList();
    } else if (heading) {
      flushPara();
      flushList();
      blocks.push(<p key={blocks.length}><strong>{inline(heading[1], events)}</strong></p>);
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return <div className="md">{blocks}</div>;
}
