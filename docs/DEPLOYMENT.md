# Deployment Guide — ISP OS on Vercel + GitHub

## 1. GitHub
- Org repo (`isp-os`), Vercel **Pro** team (org repos, 800s functions, queues/WebSockets betas).
- Branch protection on `main`: require PR ≥1 review; required checks `ci / unit`, `ci / build` (see `.github/workflows/ci.yml`); linear history; no force-push.
- Secrets (for the commented integration job): `MASTER_KEY`, `AUTH_SECRET`.

## 2. Vercel project
- Import repo; set **Root Directory = `apps/web`** (Dashboard → Settings → General → Root Directory, or pick it during import). Note: `rootDirectory` is a dashboard/CLI setting, intentionally NOT in `vercel.json` (the schema rejects it). `vercel.json` provides region `bom1`, per-route `maxDuration`, and **12 cron schedules**.
- Storage: `vercel install neon` → same region as functions. Optional Upstash Redis for prod-grade locks/rate-limits (falls back to in-memory).
- Environments (Settings → Environment Variables):

| Variable | Type | Notes |
|---|---|---|
| `DATABASE_URL` | Secret | Neon pooled URL, `sslmode=require` |
| `AUTH_SECRET` | Secret | ≥32 random chars |
| `MASTER_KEY` | **Secret** | base64 of 32 random bytes — encrypts router/payment credentials at field level |
| `CRON_SECRET` | Secret | bearer auth for `/api/cron/*` |
| `AGENT_ENROLL_SECRET` | Secret | one-time agent enrollment |
| `BASE_URL` | Config | `https://<app>.vercel.app` |
| `MPESA_*` | Secret | optional — or manage in Admin → Settings (encrypted, `environment: mock|sandbox|production`) |

## 3. Database
```bash
npx prisma migrate deploy --schema packages/db/prisma/schema.prisma   # or: db push
psql "$DATABASE_URL" -f packages/db/prisma/sql/0001_one_active_subscription.sql
npm run db:seed        # RBAC, admin, demo packages/policies, templates, simulated router
```
Protected-branch equivalent on Neon: mark the production branch **protected**.

## 4. M-Pesa (Daraja)
Admin → Settings → payment provider: paste consumer key/secret/shortcode/passkey (sealed AES-256-GCM), set `callbackUrl` to `https://<app>.vercel.app/api/v1/payments/callback`, keep **Query verification ON** (callbacks are unsigned — every success is confirmed server-side via STK Query before activation). Reconciliation sweep resolves stale STK pushes.

## 5. Network Gateway Agent (per site)
```bash
docker build -t ispos-agent apps/agent
docker run -d --restart unless-stopped \
  -e CONTROL_PLANE_URL=https://<app>.vercel.app \
  -e AGENT_NAME=site-a -e AGENT_ENROLL_SECRET=<secret> \
  -v ispos-agent-state:/data ispos-agent
```
Outbound-only (no LAN firewall changes). Routers register in Admin → Routers: adapter type + address + credentials (sealed). Watchdog alerts if an agent is silent >10 min.

## 6. Operations
- Health: `GET /api/v1/monitoring/health` (component matrix, 503 when FAILED).
- Metrics: `GET /api/v1/monitoring/metrics` (Prometheus text; admin session or `Bearer metrics-…`).
- Cron runs appear in Admin → Operations (JobRecords); every handler is Redis-locked + idempotent (Vercel cron is best-effort).
- Backups: Neon PITR + scheduled logical dumps to Vercel Blob; audit chain verifies daily (`audit-verify`).
- Rollback: Vercel Instant Rollback; migrations are additive-first.

## 7. Local dev extras
`docker compose up` = Postgres + agent; `MPESA_ENV=mock` + portal `[DEV] Simulate callback` button for full E2E without Safaricom; simulated router exercises provisioning/FUP/reconciliation with zero hardware.
