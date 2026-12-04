"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { accessToken, supabase } from "./supabase";

export type Platform = "luma" | "eventbrite" | "sloan" | "harvard" | "partiful";

export const PLATFORM: Record<Platform, string> = {
  luma: "Luma",
  eventbrite: "Eventbrite",
  sloan: "Sloan Groups",
  harvard: "Harvard",
  partiful: "Partiful",
};

export interface EventItem {
  id: string;
  platform: Platform;
  title: string;
  url: string;
  imageUrl?: string | null; // cover picture: from the platform, the feed, or the event page's preview image
  logoUrl?: string | null; // Sloan Groups: the host club's logo, shown on the colored cover
  start: string;
  end?: string | null;
  location?: string | null;
  host?: string | null;
  price?: string | null;
  category?: "professional" | "personal";
  categories?: Category[];
  soldOut?: boolean;
  /** On someone's profile only: "confirmed" (they RSVP'd) or "needs_action" (interested, RSVP not finished yet). */
  rsvp?: "confirmed" | "needs_action";
}

/** Event categories for the feed filter. Keep in sync with CATEGORIES in backend/categorize.py. */
/** The order is the display order: professional first, then format, then personal. */
export const CATEGORIES = {
  career: "Career / Recruiting",
  networking: "Networking",
  finance: "Finance & Investing",
  consulting: "Consulting & Strategy",
  tech: "Tech & Startups",
  health: "Healthcare & Biotech",
  talk: "Talk / Panel",
  workshop: "Workshop",
  food: "Food provided",
  party: "Party",
  arts: "Arts & Music",
  sports: "Sports & Fitness",
  culture: "Cultural & Community",
} as const;
export type Category = keyof typeof CATEGORIES;

/** How the For you page groups its category filter chips. Every category is in exactly one group. */
export const CATEGORY_GROUPS: [string, Category[]][] = [
  ["Professional", ["career", "networking", "finance", "consulting", "tech", "health", "talk", "workshop"]],
  ["Community", ["culture", "food", "party", "arts", "sports"]],
];
/** Shown before the label on the filter chip. */
export const CATEGORY_EMOJI: Partial<Record<Category, string>> = { food: "🍕" };

/** "2026-12-03": the calendar day of an instant in a timezone. Sortable, so ranges compare as strings. */
export function dayKey(d: Date, tz: string): string {
  return d.toLocaleDateString("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
}

/** dayKey plus n days (noon UTC avoids daylight-saving edges). */
export function addDays(key: string, n: number): string {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** An event's category labels in display order (professional first); unknown keys are dropped. */
export function categoryLabels(cats: readonly string[] | undefined): string[] {
  const have = new Set(cats ?? []);
  return (Object.keys(CATEGORIES) as Category[]).filter((c) => have.has(c)).map((c) => CATEGORIES[c]);
}

export interface FeedItem {
  event: EventItem;
  score: number;
  reason: string;
  byAgent: boolean;
  hot: { hot: boolean; score: number; label: string };
  conflict: boolean;
  canAutoSignup: boolean;
  /** Sloan programs the event is limited to; empty = open to everyone. */
  programs?: SloanProgram[];
  /** Feed order: relevance + Sloan/Harvard boost + hot boost (backend/pipeline.py priority()). */
  priority?: number;
}

/** "MBAn only", "MBA & LGO only"; empty when the event is open to everyone. */
export function programsLabel(programs: readonly string[] | undefined): string {
  return programs && programs.length > 0 ? `${programs.join(" & ")} only` : "";
}

export interface Signup {
  eventId: string;
  status: "held" | "confirmed" | "declined" | "needs_action";
  by: "agent" | "user";
  simulated: boolean;
  note?: string;
  actionUrl?: string;
}

/** Keep in sync with SloanProgram in backend/app.py. */
export const SLOAN_PROGRAMS = ["MBA", "Executive MBA", "MFin", "MBAn", "LGO", "MSMS"] as const;
export type SloanProgram = (typeof SLOAN_PROGRAMS)[number];

export interface Profile {
  onboarded: boolean;
  name: string;
  email: string;
  sloanProgram: SloanProgram | "";
  interests: string[];
  about: string;
  professionalMix: number;
  digestMax: number;
  autoSignupHot: boolean;
  hotThreshold: number;
  avoidConflicts: boolean;
  timezone: string;
  /** Background read from the uploaded resume; null without one. Edited through /api/resume/profile, not /api/profile. */
  resumeProfile?: ResumeProfile | null;
}

/** What the agent took from the resume (backend/resume.py). */
export interface ResumeProfile {
  summary: string;
  industries: string[];
  roles: string[];
  skills: string[];
  goals: string[];
  keywords: string[];
  fromFile: string;
  at: string;
  edited: boolean;
}

/** The uploaded resume (metadata only; the file stays on the server). */
export interface Resume {
  filename: string;
  size: number;
  uploadedAt: string;
}

export const RESUME_MAX_BYTES = 4 * 1024 * 1024; // keep in sync with backend/app.py
export const RESUME_EXTENSIONS = [".pdf", ".docx"]; // old .doc can't be read reliably: save it as PDF

/** Result of reading the resume: the profile, or why it couldn't be read. */
export interface ResumeReadResult {
  profile: ResumeProfile | null;
  profileError: string | null;
}

/** Uploads a resume as the raw request body (replacing any earlier one); the server reads it right away. */
export async function uploadResume(file: File): Promise<Resume & ResumeReadResult> {
  const token = await accessToken();
  const res = await fetch("/api/resume", {
    method: "POST",
    headers: {
      "Content-Type": file.type || "application/octet-stream",
      "X-Filename": encodeURIComponent(file.name),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail ?? `Upload failed (${res.status})`);
  return data as Resume & ResumeReadResult;
}

export interface Connections {
  luma: { enabled: boolean; calendars: string[] };
  eventbrite: { enabled: boolean; token: string; organizerIds: string[] };
  sloan: { enabled: boolean; icsUrls: string[] };
  harvard: { enabled: boolean; icsUrls: string[] };
  partiful: { enabled: boolean; eventUrls: string[] };
  calendars: { icsUrls: string[]; feedToken?: string };
}

export interface AgentRun {
  id: string;
  at: string;
  trigger: "scan" | "digest" | "ask";
  request?: string | null;
  steps: { tool: string; input: string; result: string }[];
  summary: string;
  error?: string | null;
  /** "Ask" only: how the agent changed the chat's event cards (update_cards), or null when it left them alone. */
  cards?: { action: "replace" | "remove"; event_ids: string[] } | null;
}

export interface AppState {
  user: { id: string; email: string };
  profile: Profile;
  resume: Resume | null;
  connections: Connections;
  feed: FeedItem[];
  /** Events limited to other Sloan programs: left out of the feed, shown on request. */
  otherPrograms?: FeedItem[];
  signups: Record<string, Signup>;
  notifications: { id: string; at: string; kind: string; title: string; body: string; eventIds: string[]; read: boolean }[];
  agentRuns: AgentRun[];
  agentNotes: string[];
  lastSync: { at: string; results: { platform: string; ok: boolean; count: number; error?: string | null }[] } | null;
  busyCount: number;
  busy: { start: string; end: string }[];
  myCalendar: { title: string; start: string; end: string; allDay: boolean; location?: string | null; free?: boolean }[];
  plans: { event: EventItem; signup: Signup }[];
  agentAvailable: boolean;
  signupMode: "dry-run" | "live";
  /** Event id → people you follow who are going. */
  friendsGoing: Record<string, Friend[]>;
  /** Follow requests waiting for your answer. */
  followRequests: number;
  /** Events you're going to that people who follow you don't see. */
  hiddenFromFollowers: string[];
}

/** Someone on Eventos, and how you're connected: `following` is your request to them, `followsMe` theirs to you. */
export interface Person {
  id: string;
  name: string;
  program: string;
  following: "pending" | "accepted" | null;
  followsMe: "pending" | "accepted" | null;
}

export interface Friend {
  id: string;
  name: string;
  /** Interested, but hasn't finished the RSVP on the event's platform yet. */
  rsvpPending?: boolean;
}

export interface People {
  requests: Person[];
  following: (Person & { eventCount: number; interestedCount?: number; next: { id: string; title: string; start: string } | null })[];
  followers: Person[];
  /** People you might want to follow, best first, with why ("Followed by Bea", "Also in MBA"…). */
  suggested: (Person & { why: string })[];
}

/** Someone's profile page. `events` is null when you can't see them (you don't follow them yet). */
export interface PersonProfile extends Person {
  me: boolean;
  followers: number;
  followingCount: number;
  events: EventItem[] | null;
}

export const firstName = (name: string) => name.trim().split(/\s+/)[0] || "Someone";

export async function api<T = unknown>(path: string, body?: unknown): Promise<T> {
  const token = await accessToken();
  const res = await fetch(`/api/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  if (res.status === 401) {
    if (!supabase) {
      throw new Error("The API requires login (SUPABASE_URL is set) but the frontend has no Supabase config: set "
        + "NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local and restart.");
    }
    window.location.href = "/login";
    throw new Error("Sign in first.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail ?? `Request failed (${res.status})`);
  return data as T;
}

// ── refresh, then the agent's review ──
// /api/scan syncs and answers right away; the agent's review (rating, alerts, held spots) runs as a second request.
// It is kept here, outside any page, so it carries on across navigation and any page can wait for it.
let review: Promise<void> | null = null;
const reviewListeners = new Set<() => void>();

/** Starts the agent's review in the background (once at a time). */
export function startReview(): Promise<void> {
  if (!review) {
    review = api("agent/scan", {}).then(() => undefined, () => undefined).finally(() => {
      review = null;
      reviewListeners.forEach((f) => f());
    });
    reviewListeners.forEach((f) => f());
  }
  return review;
}

/** True while the agent's review is running; re-renders when it starts or ends. */
export function useReviewing(onDone?: () => void): boolean {
  const [on, setOn] = useState(review !== null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    let was = review !== null;
    const f = () => {
      const now = review !== null;
      setOn(now);
      if (was && !now) done.current?.();
      was = now;
    };
    reviewListeners.add(f);
    f();
    return () => { reviewListeners.delete(f); };
  }, []);
  return on;
}

/** Sync every source (fast), then start the agent's review in the background if there is one. */
export async function scan(): Promise<void> {
  const r = await api<{ agentPending?: boolean }>("scan", {});
  if (r.agentPending) startReview();
}

/** Longest question the agent reads; post_ask in backend/app.py cuts anything longer. */
export const ASK_MAX = 1000;

/** One line of the streamed "Ask" answer (see post_ask in backend/app.py). */
export type AskEvent =
  | { type: "status"; text: string }
  | { type: "text"; text: string }
  | { type: "clear" }
  | { type: "done"; run: AgentRun };

/** One earlier question and its answer in the current chat session. */
export interface AskTurn { q: string; a: string }

/** Ask the agent; `history` is the chat so far (oldest first), so follow-ups have context, and `cards` the event cards
 * shown under it (the agent changes them only when asked). `onEvent` gets the answer
 * as it's written. Resolves with the finished run. */
export async function askStream(message: string, history: AskTurn[], cards: string[], onEvent: (e: AskEvent) => void): Promise<AgentRun> {
  const token = await accessToken();
  const res = await fetch("/api/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ message, history, cards }),
    cache: "no-store",
  });
  if (res.status === 401) {
    window.location.href = "/login";
    throw new Error("Sign in first.");
  }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail ?? `Request failed (${res.status})`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let run: AgentRun | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const e = JSON.parse(line) as AskEvent;
      if (e.type === "done") run = e.run;
      onEvent(e);
    }
  }
  if (!run) throw new Error("The answer was cut off. Try again.");
  return run;
}

/** Fetches /api/state; `refresh()` re-fetches after a mutation. */
/** Fired after a sign-up changes outside a page (the "Did you RSVP?" popup), so pages reload their state. */
export const SIGNUPS_CHANGED = "eventos:signups";

export function useAppState() {
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      setState(await api<AppState>("state"));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    refresh();
    window.addEventListener(SIGNUPS_CHANGED, refresh);
    return () => window.removeEventListener(SIGNUPS_CHANGED, refresh);
  }, [refresh]);
  return { state, error, refresh };
}

export function when(iso: string, tz = "America/New_York") {
  const d = new Date(iso);
  return {
    dow: d.toLocaleString("en-US", { weekday: "short", timeZone: tz }),
    day: d.toLocaleString("en-US", { day: "numeric", timeZone: tz }),
    month: d.toLocaleString("en-US", { month: "short", timeZone: tz }),
    time: d.toLocaleString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz }),
  };
}

export function ago(iso: string) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}
