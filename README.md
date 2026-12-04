# Eventos

An agent that finds events worth your time on **Luma, Eventbrite, MIT Sloan Groups, Harvard and Partiful**, checks them
against your calendar, warns you before they sell out, and sends a short digest twice a week. It never signs you up:
you RSVP on the event's own page.

![Eventos home page](docs/screenshot.png)

- **Backend:** Python (FastAPI) in `backend/`, served at `/api/*` (docs at http://localhost:8000/api/docs)
- **Frontend:** Next.js in `app/`
- **Database & login:** Supabase (Postgres + Auth), migrations with Alembic in `migrations/`
- **Agent:** Claude through any Anthropic-compatible endpoint (e.g. Parley), in `backend/agent.py`

## Run locally

Needs Python 3.12+ and Node 20+.

```bash
uv venv --python 3.12 .venv && uv pip install -r requirements.txt "uvicorn[standard]"
npm install
cp .env.example .env.local     # add ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL, DATABASE_URL
npm run db:migrate
npm run dev                    # API on :8000, app on http://localhost:3000
```

On Windows without `uv`: `python -m venv .venv`, then `.venv\Scripts\python -m pip install -r requirements.txt "uvicorn[standard]"`.

Without the `SUPABASE_*` variables there's no login: every request runs as one dev user.

## Supabase setup

1. Create a project. Put the transaction pooler URL (port 6543) in `DATABASE_URL` and the session pooler URL
   (port 5432) in `MIGRATIONS_DATABASE_URL`.
2. Put the project URL and publishable key in `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL` and
   `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
3. Google sign-in: create a Google OAuth client with redirect URI `https://<project-ref>.supabase.co/auth/v1/callback`
   and add it under **Authentication → Providers → Google**.
4. Under **Authentication → URL Configuration**, allow `http://localhost:3000/**` and your Vercel URL.
5. Add your own SMTP (e.g. Resend) before real users sign in; the built-in sender is heavily rate-limited.

Only the backend reads the tables (RLS is on with no policies). **Change the schema through Alembic**, not the dashboard:
edit `backend/db.py`, then

```bash
npm run db:revision "add foo to events"   # review the generated file
npm run db:migrate
```

## How it works

Refresh syncs every source and calendar feed in parallel. Code computes "hotness" (how fast an event is filling up);
Claude decides what to do with tools: rate events, check your calendar, send alerts and digests, save events you ask
for, and remember your preferences. Limits (alert counts, no repeats, never registering) are enforced in code. Without
an API key, simple rules take over.

| Path | |
|---|---|
| `backend/connectors/` | One module per platform |
| `backend/pipeline.py` | Sync, ranking, rule fallback, digests |
| `backend/agent.py` | The agent and its tools |
| `backend/hotness.py`, `backend/rank.py` | Sell-out estimates, baseline relevance |
| `backend/social.py` | Following friends and seeing what they're going to |
| `backend/db.py`, `backend/store.py`, `backend/auth.py` | Schema, per-user state, token checks |
| `backend/app.py`, `api/index.py` | FastAPI routes, Vercel entrypoint |

**Calendar:** paste Google / iCloud / Canvas iCal links for clash checks; subscribe to `/api/calendar/<secret>.ics` to
get your plans back in your calendar.

## Tests

`npm test` runs pytest (install once with `uv pip install -r requirements-dev.txt`). `tests/heldout/` is a frozen set of
real events labeled by hand, used only to measure — don't tune the code to it. See `tests/heldout/LABELING.md`.

## Deploy on Vercel

1. Import the repo (routing in `vercel.json`).
2. Set `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `CRON_SECRET` and the Supabase variables from `.env.example`;
   optionally `RESEND_API_KEY`, `NOTIFY_WEBHOOK_URL`.
3. Run `npm run db:migrate` against production before deploying schema changes.
4. Crons: scan daily at 13:00 UTC, digest Mon/Thu at 14:00 UTC.

## Not done yet

- Google Calendar OAuth instead of the secret iCal link.
- Automated sign-ups for SSO platforms (Sloan Groups, Harvard).
