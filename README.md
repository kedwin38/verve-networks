# ISP OS — Networking OS / ISP Billing System

A policy-driven **ISP Operating System**: subscriber lifecycle, M-Pesa billing, vendor-agnostic network automation (MikroTik · Tenda · Huawei · Simulated), FUP enforcement, sessions & usage accounting, reconciliation, audit, and a Network Operations Center UI.

**Architecture:** modular monolith on Next.js (App Router, TypeScript) + Neon/Vercel Postgres (Prisma) + on-prem **Network Gateway Agent** that executes network commands next to your routers. Full design: [`../NexusISP Billing OS/VERCEL_ARCHITECTURE.md`](../NexusISP%20Billing%20OS/VERCEL_ARCHITECTURE.md).

```
┌──────────────────── Vercel (control plane) ────────────────────┐
│ apps/web   Next.js: /api/v1/** · portal · admin NOC · cron      │
│            modules/: auth customers guests devices packages      │
│            policies subscriptions payments network sessions      │
│            usage fup aaa notifications audit alerts jobs events  │
│ packages/  contracts (state machines, events, capabilities)      │
│            domain (pure logic) crypto router-adapters db         │
└───────┬──────────────────────────────────────────┬──────────────┘
        │ Neon Postgres · outbox+EventLog · Redis   │ claim/result/telemetry (HTTPS, JWT)
        ▼                                          ▼
  desired state ──► NetworkCommand queue ──► apps/agent (on LAN, Docker)
  (PolicyResolver)   idempotent, retry       MikroTik API · Tenda HTTP · Huawei SSH+CoA · Sim
```

## Quick start (local)

```bash
# 1. Postgres (or point DATABASE_URL at Neon)
docker compose up -d db

# 2. Env
cp .env.example .env
#   DATABASE_URL=postgresql://ispos:ispos@localhost:5432/isp_os
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # → MASTER_KEY
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"      # → AUTH_SECRET
#   AGENT_ENROLL_SECRET=dev-enroll-secret   MPESA_ENV=mock

# 3. Install + schema + seed
npm install                                  # all workspaces
npx prisma db push --schema packages/db/prisma/schema.prisma
psql "$DATABASE_URL" -f packages/db/prisma/sql/0001_one_active_subscription.sql
npm run db:seed                              # admin@isp.local / ADMIN_PASSWORD

# 4. Run
npm run dev                                  # web on :3000
docker compose up -d agent                   # NGA enrolls + polls
```

**Try the full loop in mock mode:** register → buy package → `[DEV] Simulate successful callback` → subscription activates → agent provisions the seeded `simulated` router → watch `/admin` (Overview → live table, Operations → commands/events/audit) → usage grows → FUP throttles → `Reset FUP` restores speed.

## Deploy to Vercel

1. Push to GitHub (org repo + Vercel **Pro** team recommended).
2. Import repo in Vercel and set **Root Directory = `apps/web`** (Settings → General — `rootDirectory` is a dashboard setting, not valid in `vercel.json`). `vercel.json` sets region, crons, and function durations.
3. Marketplace: **Neon** (`vercel install neon`) — same region as functions (`bom1`).
4. Env (Production): `DATABASE_URL`, `AUTH_SECRET`, `MASTER_KEY` (Secret), `CRON_SECRET`, `AGENT_ENROLL_SECRET`, `MPESA_*` (or configure in Admin → Settings), `BASE_URL`.
5. `npx prisma migrate deploy` / `db push` + the SQL partial-index file + `npm run db:seed` (bootstrap admin).
6. Run the agent on your LAN: `docker build -t ispos-agent apps/agent && docker run -e CONTROL_PLANE_URL=https://your-app.vercel.app -e AGENT_NAME=site-a -e AGENT_ENROLL_SECRET=… ispos-agent` (first boot enrolls).

Full guide: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) · API reference: [`docs/API.md`](docs/API.md) · Tests: `npm test` (**53 passing**).

## The vendor-agnostic core directive

Everything configurable from the **Admin UI** — no code changes: packages & prices, policies (speeds/FUP/expiry/Grace), M-Pesa keys & endpoints (encrypted), router credentials per device (encrypted), notification copy & channels, job intervals, retention, lockout, rate limits. Adding a router = pick adapter type + address + credentials (`/admin/routers`). Adding a vendor = one file implementing `RouterAdapter` + `registerAdapter()` — billing/FUP/session logic never changes (Tenda proves it by declaring limited capabilities and refusing unsupported commands).
