# MedFlow — Hospital Management

MedFlow is a web app for running the day-to-day of a hospital ward: patients, beds, appointments, admissions, lab/imaging/pharmacy orders, nursing vitals, medications, billing, staff schedules, analytics, compliance and alerts, in one real-time workspace.

**Live demo: https://medflow-dusky.vercel.app**

**Try it:** open the live site, click **Continue as Visitor** to explore with generated sample data (nothing is saved), or create an account to work with real data stored in the database.

## Features

- **12 modules** covering the patient journey from admission to discharge and billing.
- **Accounts and roles**: Admin, Doctor, Nurse and Receptionist. Each role sees only the pages it needs, and the database enforces the same rules with Postgres row-level security, so the API can't be used to get around the UI.
- **Real-time sync**: changes appear instantly in every open tab and device (Supabase Realtime).
- **Audit trail**: every create, update and delete on clinical tables is logged by a database trigger with before/after snapshots.
- **Visitor mode**: a full demo with ~100 generated patients that runs entirely in the browser.
- **Exports**: CSV, JSON and text-report downloads, including printable invoices.

## Stack

| Layer | Choice |
|---|---|
| Frontend | React 18, TypeScript, Vite, Tailwind CSS, shadcn/ui, Framer Motion, Recharts |
| Backend | Supabase (Postgres, Auth, Row-Level Security, Realtime) |
| Hosting | Vercel |

## Run it locally

1. Create a free project at [supabase.com](https://supabase.com).
2. In the project's **SQL Editor**, run [`supabase/migrations/20261205000000_medflow_schema.sql`](supabase/migrations/20261205000000_medflow_schema.sql). It creates every table, policy and trigger, and adds a starting set of beds.
3. Optional: in **Authentication → Sign In / Providers → Email**, turn off **Confirm email** so new accounts can sign in immediately.
4. Copy `.env.example` to `.env` and fill in your project URL and anon (publishable) key from **Project Settings → API**.
5. Install and start:

```sh
npm install
npm run dev      # http://localhost:8080
npm run build    # production build in dist/
```

## Deploy

Import the repository in Vercel, add the same `VITE_SUPABASE_*` environment variables, and deploy. `vercel.json` already handles client-side routing.

Google sign-in is optional: configure the Google provider in Supabase Auth, then set `VITE_ENABLE_GOOGLE_AUTH=true` to show the button.

## Status

MedFlow is a student project. It has not been audited for HIPAA or any other healthcare standard, so use demo data only.
