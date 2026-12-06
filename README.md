<p align="center">
  <img src="public/icon.svg" width="96" height="96" alt="MedFlow logo" />
</p>

<h1 align="center">MedFlow</h1>

<p align="center">
  Real-time hospital management: patients, beds, appointments, orders, medications, billing and staff in one workspace.
  <br /><br />
  <a href="https://medflow-dusky.vercel.app"><b>Live demo</b></a> ·
  <a href="#run-it-locally">Run locally</a> ·
  <a href="#how-it-works">How it works</a>
</p>

![MedFlow dashboard](docs/dashboard.jpg)

## Why

Small hospitals and clinics often track beds on whiteboards and patients in spreadsheets. MedFlow puts the whole ward in one shared screen that updates live for everyone, and it limits what each role can see and change.

**Try it:** open the [live demo](https://medflow-dusky.vercel.app), choose **Continue as Visitor** to explore ~100 generated patients (stored only in your browser), or create an account to work against the real database.

## Features

| Module | What it does |
|---|---|
| Dashboard | Live occupancy, active patients, today's appointments, staff on roster, bed bars by ward, unread alerts |
| Patients | Admit, edit, search and discharge; conditions, allergies, insurance, emergency contact |
| Beds | Ward and floor-plan views; assign, discharge, cleaning and maintenance states |
| Appointments | Schedule by doctor, department and type; status tracking |
| Orders | Lab, imaging and pharmacy orders with priority and results |
| Nursing | Vitals and nursing notes per patient |
| Medications | Prescriptions with dose, route, frequency and administration log |
| Billing | Invoices, payments and printable bills |
| Staff | Roster, shifts and departments |
| Analytics | Admissions vs discharges, revenue, ward occupancy, condition mix, length of stay |
| Compliance | Audit trail of every clinical change |
| Notifications | Alerts with priority, read/unread and sound |
| AI assistant | Chat panel on every page that answers questions from live data and does the work: admit, move beds, record vitals, book, prescribe, bill |

![Bed management](docs/beds.jpg)

## AI assistant

Click **Ask AI** on any page and type what you need, in English or Hindi: *"admit Asha Rao, 34, fever, bed A-102"*, *"which beds are free in ICU?"*, *"book Ravi a follow-up tomorrow at 10"*, *"mark Asha's bill as paid"*.

- **Does the work, live.** 25 tools cover patients, vitals, beds, appointments, staff, orders, medications, bills and alerts. Each step shows in the chat as it runs, and every page refreshes the moment it changes something.
- **Same permissions as you.** The `ai-assistant` edge function verifies your session and runs every query as you, so the database's role policies apply. A receptionist can't use it to prescribe drugs. No service-role key.
- **Any AI provider.** Works with a Google Gemini, Anthropic Claude, OpenAI, Groq or OpenRouter key. It detects the provider from the key, picks a model, and falls back to another model if one is rate-limited.

## How it works

```
Browser (React + Vite)
   │  supabase-js (publishable key + user JWT)
   ▼
Supabase
   ├─ Auth ............ email/password, optional Google
   ├─ Postgres ........ 11 tables, row-level security on every one
   ├─ Triggers ........ new user → profile + role, every write → audit_log
   ├─ Realtime ........ table changes pushed to every open tab
   └─ Edge Function ... ai-assistant: AI model + tools, runs as the signed-in user
```

- **Roles are enforced by the database, not the UI.** Admin, Doctor, Nurse and Receptionist each get their own row-level-security policies, so calling the API directly can't bypass them. A sign-up's role is set by a `SECURITY DEFINER` trigger; the client never writes to `user_roles`.
- **Audit trail.** Every insert, update and delete on clinical tables is written to `audit_log` with before and after snapshots.
- **Fast first load.** Each page is a lazy-loaded chunk; React, Supabase, charts and animation libraries are split into their own cached bundles.
- **Never sleeps.** Free Supabase projects pause after a week without traffic. A Vercel Cron job calls `/api/keepalive` every day, and a GitHub Action calls the database's `keepalive()` function every 3 days as a backup.

## Stack

| Layer | Choice |
|---|---|
| Frontend | React 18, TypeScript, Vite, Tailwind CSS, shadcn/ui, Framer Motion, Recharts |
| Backend | Supabase: Postgres, Auth, Row-Level Security, Realtime |
| Hosting | Vercel (static site + one serverless function + cron) |
| Type | Gilroy for headings, Inter for UI text |

## Run it locally

1. Create a free project at [supabase.com](https://supabase.com).
2. In **SQL Editor**, run [`supabase/migrations/20261205000000_medflow_schema.sql`](supabase/migrations/20261205000000_medflow_schema.sql). It creates every table, policy, trigger and the `keepalive()` function, and seeds 48 beds across 6 wards.
3. Optional: in **Authentication → Sign In / Providers → Email**, turn off **Confirm email** so new accounts can sign in immediately.
4. Copy `.env.example` to `.env` and fill in the project URL and publishable key from **Project Settings → API**.
5. Install and start:

```sh
npm install
npm run dev      # http://localhost:8080
npm run build    # production build in dist/
```

## Deploy

1. Import the repo in Vercel (framework: Vite) and add `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`.
2. Deploy. `vercel.json` handles client-side routing and registers the daily keepalive cron.
3. AI assistant: deploy `supabase/functions/ai-assistant` (`supabase functions deploy ai-assistant`, or paste it into **Edge Functions → Deploy a new function** with JWT verification off; it checks the session itself). Then add one key in **Edge Functions → Secrets**: `GEMINI_API_KEY` (free from [Google AI Studio](https://aistudio.google.com/apikey)), or `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`. Opening the function URL in a browser shows which provider and model it will use.
4. Optional: configure the Google provider in Supabase Auth and set `VITE_ENABLE_GOOGLE_AUTH=true` to show the Google button.

## Project layout

```
src/pages/            Landing, Login, app shell
src/components/       one component per module, plus BrandMark, Sidebar, shadcn/ui
src/contexts/         auth/roles and hospital data (Supabase + realtime)
api/keepalive.js      Vercel function that pings the database
supabase/functions/   ai-assistant (multi-provider AI + 25 tools)
supabase/migrations/  full schema, policies, triggers and seed beds
.github/workflows/    backup keepalive
```

## Status

MedFlow is a student project built with [Claude Code](https://claude.com/claude-code). It has not been audited for HIPAA or any other healthcare standard, so use demo data only.

## License

MIT
