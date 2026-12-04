"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { EventCard } from "@/components/EventCard";
import { Markdown, linkedEventIds } from "@/components/Markdown";
import {
  CATEGORIES, CATEGORY_EMOJI, CATEGORY_GROUPS, type Category, type FeedItem, PLATFORM, type Platform, ASK_MAX, type AskTurn, addDays, ago, api, askStream,
  dayKey, scan, useAppState, useReviewing,
} from "@/lib/api";
import { PriceRange } from "@/components/PriceRange";
import { balanceMix } from "@/lib/mix";
import { PRICE_MAX, type PriceFilter, matchesPrice, money } from "@/lib/price";
import { isActive, parseQuery, searchFeed } from "@/lib/search";
import { useTypewriter } from "@/lib/useTypewriter";
function greeting(tz: string) {
  const h = Number(new Date().toLocaleString("en-US", { hour: "numeric", hourCycle: "h23", timeZone: tz }));
  return h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

type Tab = "foryou" | "hot" | "going";
type DateRange = "any" | "this" | "next" | "other";
const DATE_CHIPS: [DateRange, string][] = [["any", "Any date"], ["this", "This week"], ["next", "Next week"], ["other", "Other…"]];
/** Order of the platform filter chips (after "All"). */
const PLATFORM_ORDER: Platform[] = ["sloan", "harvard", "luma", "partiful", "eventbrite"];
const FIRST = 12; // most relevant first (four rows of three boxes); "Show more" reveals the rest
const PAGE = 12;

/** One question and its answer in the chat. live = asked on this page load (typed out word by word). */
type Turn = { q: string; a: string; error?: boolean; status?: string; pending?: boolean; live?: boolean };
/** The chat is kept for this browser tab (it survives a refresh) until "New chat". */
const CHAT_KEY = "eventos.chat";
const HISTORY_SENT = 10; // earlier turns sent with each question, so follow-ups have context
const ANSWER_SENT = 8000; // longest answer sent back as context (the server rejects more)

export default function Home() {
  const router = useRouter();
  const { state, error, refresh } = useAppState();
  const [tab, setTab] = useState<Tab>("foryou");
  const [shown, setShown] = useState(FIRST);
  const [plat, setPlat] = useState<Platform | "all">("all");
  const [cats, setCats] = useState<Category[]>([]); // empty = all; otherwise events that have ALL selected categories
  const [showCats, setShowCats] = useState(false); // category rows start collapsed to keep the page calm
  const [range, setRange] = useState<DateRange>("any");
  const [from, setFrom] = useState(""); // "Other…" range, as yyyy-mm-dd; empty = open-ended
  const [to, setTo] = useState("");
  const [price, setPrice] = useState<PriceFilter>({ mode: "any" });
  const [showOther, setShowOther] = useState(false); // also show events limited to other Sloan programs
  const [q, setQ] = useState("");
  const [search, setSearch] = useState(""); // title search across all tabs (separate from the Ask box)
  const [asking, setAsking] = useState(false);
  const [chat, setChat] = useState<Turn[]>([]);
  // The chat's event cards: every event an answer recommends is added; the agent removes or replaces them only when the
  // user asks (update_cards). Rejected events stay out for the rest of the chat.
  const [cards, setCards] = useState<string[]>([]);
  const [rejected, setRejected] = useState<string[]>([]);
  const [nextCards, setNextCards] = useState<string[] | null>(null); // applied once the answer is typed out
  const last = chat[chat.length - 1];
  const typed = useTypewriter(last?.live && !last.error ? last.a : ""); // the newest answer, revealed word by word
  // A follow-up waits until the previous answer is finished: received and typed out in full.
  const answering = asking || (!!last?.live && !last.error && typed !== last.a);
  const userId = state?.user.id;
  const loadedFor = useRef<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const [chatOpen, setChatOpen] = useState(true); // the conversation can be folded away; the reply box stays
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true); // follow new text to the bottom unless they've scrolled up to read
  useEffect(() => {
    const el = log.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [chat, typed, chatOpen]);
  // The ask box starts one line tall and grows as the text wraps (up to the CSS max-height, then it scrolls).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [q]);
  // When an answer has just finished, put the cursor back in the reply box (it moved under the answer).
  const liveAnswer = !!last?.live;
  useEffect(() => {
    if (!answering && liveAnswer) box.current?.focus({ preventScroll: true });
  }, [answering, liveAnswer]);
  const [scanning, setScanning] = useState(false);
  const reviewing = useReviewing(refresh); // the agent's review after a refresh; reload the feed when it's done

  useEffect(() => {
    if (state && !state.profile.onboarded) router.replace("/onboarding");
  }, [state, router]);

  // Restore this tab's chat, then keep it saved as it grows (finished turns only).
  useEffect(() => {
    if (!userId || loadedFor.current === userId) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(`${CHAT_KEY}.${userId}`) ?? "null") as
        { turns: Turn[]; cards: string[]; rejected?: string[] } | null;
      if (saved && Array.isArray(saved.turns)) {
        setChat(saved.turns);
        setCards(Array.isArray(saved.cards) ? saved.cards : []);
        setRejected(Array.isArray(saved.rejected) ? saved.rejected : []);
      }
    } catch { /* unreadable: start fresh */ }
    loadedFor.current = userId;
  }, [userId]);
  useEffect(() => {
    if (!userId || loadedFor.current !== userId) return;
    const turns = chat.filter((t) => !t.pending).map(({ q, a, error }) => ({ q, a, error }));
    sessionStorage.setItem(`${CHAT_KEY}.${userId}`, JSON.stringify({ turns, cards, rejected }));
  }, [chat, cards, rejected, userId]);
  useEffect(() => {
    if (answering || !nextCards) return;
    setCards(nextCards);
    setNextCards(null);
  }, [answering, nextCards]);

  if (error) return <p className="empty">Can&apos;t reach the server right now.<br /><span className="small">{error}</span></p>;
  if (!state || !state.profile.onboarded) return <Loading />;

  const tz = state.profile.timezone;
  const su = state.signups;
  const open = (r: FeedItem) => !su[r.event.id] && !r.event.soldOut;
  const other = state.otherPrograms ?? [];
  // "Show events for other programs" mixes them back in, in the same order the server uses (priority, then soonest).
  const feed = showOther && other.length > 0
    ? [...state.feed, ...other].sort((a, b) => (b.priority ?? b.score) - (a.priority ?? a.score) || a.event.start.localeCompare(b.event.start))
    : state.feed;
  // Events the Ask answer links to ([title](event:<id>)): every event the page knows, other programs included.
  const byId = new Map([...state.feed, ...other].map((r) => [r.event.id, r]));
  const lookup = (id: string) => byId.get(id)?.event;
  // Cards for events the page no longer has (e.g. marked "Not for me") drop out.
  const cardItems = cards.map((id) => byId.get(id)).filter((r): r is FeedItem => !!r);
  function newChat() {
    setChat([]);
    setCards([]);
    setRejected([]);
    setNextCards(null);
  }
  const held = feed.filter((r) => su[r.event.id]?.status === "held");
  const hot = feed.filter((r) => open(r) && r.hot.hot);
  const forYou = feed.filter(open);
  const going = feed.filter((r) => su[r.event.id] && !["held", "declined"].includes(su[r.event.id].status));
  const lists: Record<Tab, FeedItem[]> = { foryou: forYou, hot, going };
  // While searching, results come from the whole feed (every tab), not just the selected one.
  const query = parseQuery(search);
  const searching = isActive(query);
  const inTab = searching ? searchFeed(feed, query) : lists[tab];
  // How many events of this tab/search are for other programs (for the link's count).
  const otherHere = (searching ? searchFeed(other, query) : other.filter(tab === "hot" ? (r) => open(r) && r.hot.hot : tab === "foryou" ? open : () => false)).length;
  const program = state.profile.sloanProgram;
  const onSearch = (v: string) => { setSearch(v); setShown(FIRST); setPlat("all"); };
  const platforms = PLATFORM_ORDER.filter((p) => inTab.some((r) => r.event.platform === p));
  const byPlat = plat === "all" ? inTab : inTab.filter((r) => r.event.platform === plat);
  // Date filter, in calendar weeks (Mon–Sun) in the user's timezone: this week = today through Sunday.
  const today = dayKey(new Date(), tz);
  const sunday = addDays(today, 6 - ((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
  const bounds: Record<DateRange, [string, string]> = {
    any: ["", ""], this: [today, sunday], next: [addDays(sunday, 1), addDays(sunday, 7)], other: [from, to],
  };
  const inRange = (r: FeedItem, k: DateRange) => {
    const [a, b] = bounds[k];
    const d = dayKey(new Date(r.event.start), tz);
    return (!a || d >= a) && (!b || d <= b);
  };
  const inDates = byPlat.filter((r) => inRange(r, range));
  const byDate = inDates.filter((r) => matchesPrice(r.event.price, price)); // dates, then price
  const pickRange = (k: DateRange) => {
    if (k === "other" && !from && !to) setFrom(addDays(sunday, 8)); // start where "Next week" ends; open-ended
    setRange(k);
    setShown(FIRST);
  };
  const catsOf = (r: FeedItem) => r.event.categories ?? [];
  const hasAll = (r: FeedItem, want: Category[]) => want.every((c) => catsOf(r).includes(c));
  // A chip's count = how many events you'd see with it selected (on top of what's already selected).
  const catCount = (c: Category) => byDate.filter((r) => hasAll(r, cats.includes(c) ? cats : [...cats, c])).length;
  // Chips that would still leave some events when added, plus the selected ones (so they can always be turned off).
  const catChips = (Object.keys(CATEGORIES) as Category[]).filter((c) => cats.includes(c) || catCount(c) > 0);
  const filtered = byDate.filter((r) => hasAll(r, cats));
  // For you without category chips follows the professional/personal mix on average (a picked category is already one kind).
  const items = tab === "foryou" && !searching && cats.length === 0 ? balanceMix(filtered, state.profile.professionalMix) : filtered;
  const toggleCat = (c: Category) => { setCats(cats.includes(c) ? cats.filter((x) => x !== c) : [...cats, c]); setShown(FIRST); };
  const clearFilters = () => { setCats([]); setRange("any"); setPrice({ mode: "any" }); setShown(FIRST); };
  const pickPrice = (f: PriceFilter) => { setPrice(f); setShown(FIRST); };
  const priceCount = (f: PriceFilter) => inDates.filter((r) => matchesPrice(r.event.price, f)).length;
  const failed = state.lastSync?.results.filter((r) => !r.ok) ?? [];
  const first = state.profile.name.split(" ")[0];

  async function ask(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const question = q.trim();
    if (!question || answering) return;
    // The chat so far goes with the question, so the agent can follow up on it.
    const history: AskTurn[] = chat.filter((t) => !t.error && !t.pending && t.a).slice(-HISTORY_SENT)
      .map((t) => ({ q: t.q.slice(0, ASK_MAX), a: t.a.slice(0, ANSWER_SENT) }));
    const setLast = (patch: Partial<Turn>) => setChat((c) => c.map((t, i) => (i === c.length - 1 ? { ...t, ...patch } : t)));
    setChat((c) => [...c, { q: question, a: "", status: "Thinking…", pending: true, live: true }]);
    setChatOpen(true);
    pinned.current = true;
    setQ("");
    setAsking(true);
    let text = "";
    try {
      // The answer appears word by word; a status line shows what the agent is doing until the words start.
      const run = await askStream(question, history, cards, (ev) => {
        if (ev.type === "text") text += ev.text;
        else if (ev.type === "clear") text = "";
        if (ev.type === "status") setLast({ a: text, status: ev.text });
        else if (ev.type !== "done") setLast({ a: text, status: text ? undefined : "Thinking…" });
      });
      const answer = run.summary || text || "Done.";
      setLast(run.error ? { a: run.error, error: true, pending: false, status: undefined } : { a: answer, pending: false, status: undefined });
      if (!run.error) {
        // Removing or replacing cards happens only when the user asked (update_cards); after that, every event this
        // answer recommends is added, unless it's already a card or was rejected earlier in the chat.
        const change = run.cards;
        let next = cards;
        let out = rejected;
        if (change?.action === "replace") {
          out = [...out, ...cards.filter((id) => !change.event_ids.includes(id))];
          next = change.event_ids;
        } else if (change?.action === "remove") {
          out = [...out, ...change.event_ids];
          next = cards.filter((id) => !change.event_ids.includes(id));
        }
        const added = linkedEventIds(answer).filter((id) => !next.includes(id) && !out.includes(id));
        setRejected([...new Set(out)]);
        setNextCards([...next, ...added]);
      }
      refresh();
    } catch (err) {
      setLast({ a: err instanceof Error ? err.message : String(err), error: true, pending: false, status: undefined });
      setQ(question); // let them try again without retyping
    } finally {
      setAsking(false);
    }
  }

  async function refreshNow() {
    setScanning(true);
    try {
      await scan();
      await refresh();
    } finally {
      setScanning(false);
    }
  }

  const TABS: [Tab, string][] = [["foryou", "For you"], ["hot", "Selling fast"], ["going", "Going"]];

  const askBox = state.agentAvailable && (<>
    <form className="ask" onSubmit={ask}>
      {/* Enter sends; Shift+Enter starts a new line. */}
      <textarea ref={box} value={q} onChange={(e) => setQ(e.target.value)} disabled={answering} maxLength={ASK_MAX} aria-describedby="ask-count" rows={1}
                aria-label="Ask Eventos"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); }
                }}
                placeholder={answering ? "Answering…" : chat.length > 0 ? "Reply" : "Ask anything — “something fun Saturday night?”"} />
      <button className="ask-send" disabled={answering || !q.trim()} aria-label="Send" title="Send (Enter)">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 5v7a3 3 0 0 1-3 3H5M9 11l-4 4 4 4" />
        </svg>
      </button>
    </form>
    {q.length > 0 && (
      <div id="ask-count" className={`ask-count small ${q.length >= ASK_MAX ? "warn" : "faint"}`} aria-live="polite">
        {q.length >= ASK_MAX ? `Limit reached: ${ASK_MAX} characters` : `${q.length} / ${ASK_MAX} characters`}
      </div>
    )}
  </>);

  return (
    <main className="fade">
      <h1 className="display greeting">{greeting(tz)}{first ? `, ${first}` : ""}.</h1>
      <p className="lede">
        {state.lastSync ? `Updated ${ago(state.lastSync.at)}` : "Not checked yet"}
        {" · "}
        <button className="link" onClick={refreshNow} disabled={scanning || reviewing}>{scanning ? "Checking…" : reviewing ? "Reviewing your matches…" : "Refresh"}</button>
        {failed.length > 0 && (
          <> · <Link href="/sources" className="warn">{failed.map((f) => f.platform).join(", ")} didn&apos;t load</Link></>
        )}
      </p>

      {chat.length === 0 && askBox}
      {chat.length > 0 && (
        <section className="chat" aria-label="Chat with Eventos">
          <div className="chat-head">
            <button className="chat-toggle small muted" onClick={() => setChatOpen(!chatOpen)} aria-expanded={chatOpen} aria-controls="chat-log">
              <span className={`chev ${chatOpen ? "open" : ""}`} aria-hidden="true">›</span>
              Chat · {chat.length} {chat.length === 1 ? "question" : "questions"}{chatOpen ? "" : " (hidden)"}
            </button>
            <span className="chat-actions">
              <button className="link small" onClick={() => setChatOpen(!chatOpen)}>{chatOpen ? "Hide" : "Show"}</button>
              <button className="link small" onClick={newChat} disabled={answering}>New chat</button>
            </span>
          </div>
          <div className="chat-log" id="chat-log" ref={log} hidden={!chatOpen}
               onScroll={(e) => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
          {chat.map((t, i) => {
            const shown = t.live && i === chat.length - 1 && !t.error ? typed : t.a;
            return (
              <div className="turn" key={i}>
                <div className="ask-q">{t.q}</div>
                <div className={`answer ${t.error ? "err" : ""}`}>
                  {t.error ? t.a : (
                    <>
                      {shown && <Markdown text={shown} events={lookup} />}
                      {t.status && <div className="answer-status" aria-live="polite">{t.status}</div>}
                    </>
                  )}
                </div>
              </div>
            );
          })}
          </div>
          <div className="chat-ask">{askBox}</div>
        </section>
      )}
      {cardItems.length > 0 && (
        <section className="answer-events" aria-label="Events from this chat">
          <div className="cards">
            {cardItems.map((r) => <EventCard key={r.event.id} item={r} signup={su[r.event.id]} tz={tz} onChange={refresh} />)}
          </div>
        </section>
      )}

      {held.length > 0 && (
        <section className="callout">
          <div className="callout-title">I saved you {held.length === 1 ? "a spot" : `${held.length} spots`}. Still going?</div>
          <div className="cards">
            {held.map((r) => <EventCard key={r.event.id} item={r} signup={su[r.event.id]} tz={tz} onChange={refresh} friends={state.friendsGoing?.[r.event.id]} hidden={state.hiddenFromFollowers?.includes(r.event.id)} />)}
          </div>
        </section>
      )}

      <div className="tabs-row">
        <div className="tabs" role="tablist">
          {TABS.map(([k, label]) => {
            const on = !searching && tab === k;
            return (
              <button key={k} role="tab" aria-selected={on} className={on ? "on" : ""} onClick={() => { setTab(k); setSearch(""); setShown(FIRST); setPlat("all"); }}>
                {label}{lists[k].length > 0 && <span className="n">{lists[k].length}</span>}
              </button>
            );
          })}
        </div>
        <div className="tab-search" role="search">
          <input
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") onSearch(""); }}
            placeholder="Search events"
            aria-label="Search events by name"
          />
          {search && <button className="x" aria-label="Clear search" onClick={() => onSearch("")}>×</button>}
        </div>
      </div>
      {searching && (
        <p className="results-note" aria-live="polite">
          {inTab.length} {inTab.length === 1 ? "result" : "results"} across all events
        </p>
      )}

      {platforms.length > 1 && (
        <div className="filters">
          {(["all", ...platforms] as const).map((p) => (
            <button key={p} className={`chip sm ${plat === p ? "on" : ""}`} onClick={() => { setPlat(p); setShown(FIRST); }}>
              {p !== "all" && <span className={`dot plat-${p}`} />}
              {p === "all" ? "All" : PLATFORM[p]}
              <span className="n">{p === "all" ? inTab.length : inTab.filter((r) => r.event.platform === p).length}</span>
            </button>
          ))}
        </div>
      )}

      {byPlat.length > 0 && (
        <div className="filters" role="group" aria-label="Filter by date">
          {DATE_CHIPS.map(([k, label]) => (
            <button key={k} aria-pressed={range === k} className={`chip sm ${range === k ? "on" : ""}`} onClick={() => pickRange(k)}>
              {label}
              {(k !== "other" || range === "other") && <span className="n">{byPlat.filter((r) => inRange(r, k)).length}</span>}
            </button>
          ))}
        </div>
      )}
      {range === "other" && (
        <div className="date-range">
          <label>From <input type="date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setShown(FIRST); }} /></label>
          <label>To <input type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setShown(FIRST); }} /></label>
          {from && to && to < from && <span className="small warn">“To” is before “From”.</span>}
        </div>
      )}

      {inDates.length > 0 && (
        <div className="filters" role="group" aria-label="Filter by price">
          <button aria-pressed={price.mode === "any"} className={`chip sm ${price.mode === "any" ? "on" : ""}`} onClick={() => pickPrice({ mode: "any" })}>
            Any price
          </button>
          <button aria-pressed={price.mode === "free"} className={`chip sm ${price.mode === "free" ? "on" : ""}`} onClick={() => pickPrice({ mode: "free" })}
                  title="Free events, events with a free ticket, and events that list no price (most campus events)">
            Free<span className="n">{priceCount({ mode: "free" })}</span>
          </button>
          <button aria-pressed={price.mode === "range"} className={`chip sm ${price.mode === "range" ? "on" : ""}`}
                  onClick={() => pickPrice(price.mode === "range" ? price : { mode: "range", min: 0, max: PRICE_MAX })}>
            {price.mode === "range" ? `${money(price.min)} – ${money(price.max)}` : "Price range…"}
            {price.mode === "range" && <span className="n">{byDate.length}</span>}
          </button>
        </div>
      )}
      {price.mode === "range" && (
        <PriceRange min={price.min} max={price.max} onChange={(min, max) => pickPrice({ mode: "range", min, max })} />
      )}

      {(catChips.length > 0 || cats.length > 0) && (
        <div className="filters">
          <button className={`chip sm ${cats.length > 0 ? "on" : ""}`} aria-expanded={showCats} aria-controls="cat-groups" onClick={() => setShowCats(!showCats)}>
            Categories{cats.length > 0 && <span className="n">{cats.length}</span>}
            <span aria-hidden="true">{showCats ? "▴" : "▾"}</span>
          </button>
          {cats.length > 0 && <button className="link small" onClick={() => { setCats([]); setShown(FIRST); }}>Clear</button>}
        </div>
      )}
      {showCats && (
        <div className="cat-groups" id="cat-groups">
          {CATEGORY_GROUPS.map(([label, group]) => {
            const chips = group.filter((c) => catChips.includes(c));
            if (chips.length === 0) return null;
            return (
              <div className="chip-group" key={label} role="group" aria-label={`${label} categories`}>
                <div className="chip-group-label">{label}</div>
                <div className="filters">
                  {chips.map((c) => (
                    <button key={c} aria-pressed={cats.includes(c)} className={`chip sm ${cats.includes(c) ? "on" : ""}`} onClick={() => toggleCat(c)}>
                      {CATEGORY_EMOJI[c] && <span aria-hidden="true">{CATEGORY_EMOJI[c]}</span>}
                      {CATEGORIES[c]}
                      <span className="n">{catCount(c)}</span>
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {items.length > 0 ? (
        <>
          <div className="cards">
            {items.slice(0, shown).map((r) => <EventCard key={r.event.id} item={r} signup={su[r.event.id]} tz={tz} onChange={refresh} friends={state.friendsGoing?.[r.event.id]} hidden={state.hiddenFromFollowers?.includes(r.event.id)} />)}
          </div>
          {items.length > shown && (
            <button className="more" onClick={() => setShown(shown + PAGE)}>Show more <span className="faint">({items.length - shown} more)</span></button>
          )}
        </>
      ) : (
        <p className="empty">
          {(cats.length > 0 || range !== "any" || price.mode !== "any") && byPlat.length > 0 ? <>Nothing here matches those filters. <button className="link u" onClick={clearFilters}>Clear filters</button></>
            : searching ? <>No upcoming events match “{search.trim()}”. <button className="link u" onClick={() => onSearch("")}>Clear search</button></>            : tab === "going" ? "Nothing on your calendar yet."
            : tab === "hot" ? "Nothing is selling out right now."
            : feed.length === 0 ? <>No events yet. <Link href="/sources" className="u">Add a source</Link></>
            : "You've seen everything. Check back soon."}
        </p>
      )}

      {tab !== "going" && (showOther || otherHere > 0) && (
        <p className="other-programs small muted">
          {showOther
            ? <button className="link" onClick={() => { setShowOther(false); setShown(FIRST); }}>Hide events for other programs</button>
            : <>
                <button className="link" onClick={() => setShowOther(true)}>
                  Show {otherHere} {otherHere === 1 ? "event" : "events"} for other programs
                </button>
                {program && <> · limited to programs other than {program}</>}
              </>}
        </p>
      )}
    </main>
  );
}

function Loading() {
  return (
    <main style={{ marginTop: 56 }}>
      <div className="skeleton" style={{ width: "50%", height: 30 }} />
      <div className="skeleton" style={{ width: "30%" }} />
      <div className="skeleton" style={{ width: "100%", height: 64, marginTop: 40 }} />
      <div className="skeleton" style={{ width: "100%", height: 64 }} />
    </main>
  );
}
