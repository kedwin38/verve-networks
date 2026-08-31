# API Reference — ISP OS (`/api/v1`)

All responses: `{ success, data | error, code, correlationId }`. Auth = HttpOnly JWT cookies (`ispos_customer`, `ispos_admin`) or `Authorization: Bearer` for agents. RBAC permissions noted per route.

## Auth & self-service
| Method Path | Auth | Description |
|---|---|---|
| POST `/auth/register` `{phone,password,email?}` | — | customer signup (Argon2id, lockout policy) |
| POST `/auth/login` `{phone,password}` | — | sets customer session cookie |
| POST `/auth/logout` | any | clears sessions |
| GET `/auth/me` | customer | profile |
| GET `/customer/me` | customer | portal aggregate: subscription, connection state, speed, devices |
| GET `/customer/me/usage` | customer | usage summary + FUP status |
| GET `/customer/me/sessions` | customer | sessions + payments |
| POST `/guests/session` `{phone?|macAddress?|ipAddress?,routerId?}` | — | guest identity (spec §48) |

## Catalog
| GET `/packages` `?activeOnly=` | — | public catalog |
| GET `/packages/{id}` | — | detail |
| POST/PATCH/DELETE `/packages[/{id}]` | `package.write` | full CRUD (DRAFT→ACTIVE→RETIRED) |
| GET `/policies` · `/policies/{id}` | `policy.read` | network policy templates |
| POST/PATCH/DELETE `/policies[/{id}]` | `policy.write` | CRUD; PATCH bumps version → convergence |

## Payments (M-Pesa)
| POST `/payments/initiate` `{phone,packageId,macAddress?,idempotencyKey?}` | rate-limited | STK push; guests allowed; idempotent by key |
| POST `/payments/callback` | Safaricom | **always 200**; Query-API verified; idempotent (ref+receipt) |
| GET `/payments` | customer-own or `payment.read` | history |
| GET `/payments/{id}` | owner or `payment.read` | detail (ownership enforced) |
| POST `/payments/{id}/refund` `{reason?}` | `payment.refund` | refund + deprovision |
| POST `/payments/{id}/dev-complete` | dev only | simulate success callback (mock mode) |

## Customers & subscriptions (admin)
| GET `/customers` `?search&status&page` | `customer.read` | list + active-sub summary |
| GET `/customers/{id}` | `customer.read` | full detail (identity/net/usage/financial/ops/audit views, spec §76) |
| POST `/customers/{id}/{action}` | see permission | `suspend` `reactivate` `block` (`customer.suspend`) · `disconnect` (`customer.disconnect`) · `reset-fup` `override` (`override.manage`) · `change-package` `convert` — **command-based** (spec §77) |
| GET `/subscriptions` `?customerId&status` | `subscription.read` | list |

## Sessions / usage / FUP
| GET `/sessions` `?status&routerId` | `session.read` | live + history |
| POST `/sessions/{id}/disconnect` `{reason?}` | `session.disconnect` | DISCONNECT command via agent |
| GET `/fup` | customer | own FUP status (customer view) |

## Network & routers
| GET `/routers` | `router.read` | registry + adapter catalog + capabilities |
| POST `/routers` | `router.manage` | add any vendor: adapterType + address + credentials (sealed) |
| GET/PATCH/DELETE `/routers/{id}` | `router.manage` | manage / rotate credentials |
| POST `/routers/{id}/health-check` · `/sync` | `router.manage` / `network.reconcile` | force probe / full sync |
| GET `/network` | `network.read` | desired states + command queue + drift reports |

## AAA (enforcement points)
| POST `/aaa/authenticate` `{phone,password}` or `{macAddress}` | rate-limited | identity |
| POST `/aaa/authorize` `{customerId,macAddress?}` | enforcement | decision + PolicySnapshot (device limits enforced) |
| POST `/aaa/account` `{sessionId?,subscriptionId,downloadBytes,uploadBytes}` | enforcement | usage delta |

## Agent ingress (JWT `Authorization: Bearer`)
| POST `/agent/enroll` `{enrollSecret,name,publicKey}` | enroll secret | returns agent token |
| POST `/agent/heartbeat` | agent | presence + token renewal |
| POST `/agent/commands/claim` `{routerKeys?,limit?}` | agent | SKIP-LOCKED claim incl. resolved creds |
| POST `/agent/commands/result` `{results[]}` | agent | ladder: SUCCESS / FAILED→retry / terminal |
| POST `/agent/telemetry` `{routers[]}` | agent | health, sessions, SYNC_FULL actual states |

## Ops
| GET `/events` · `/events/stream` (SSE) | `monitoring.read` | consumer log + realtime NOC feed |
| GET `/jobs` · POST `/jobs` `{jobType}` | `jobs.read` / `jobs.run` | records + manual run |
| GET `/audit` `?resourceType&actorType&verify=true` | `audit.read` | hash-chained trail + chain verification |
| GET `/monitoring/health` · `/metrics` · `/kpis` | `monitoring.read` | components, Prometheus, NOC KPIs+live table |
| GET `/reports` `?days` | `report.read` | revenue, packages, usage analytics |
| GET/PUT `/admin/settings` | `settings.read/write` | **everything-configurable** runtime settings |
| GET/PUT `/admin/payment-config` | `payment.config` | provider config (masked, encrypted) |
| GET/PUT `/admin/templates` | `settings.*` | notification copy per channel |
| GET/POST `/admin/users` · PATCH/DELETE `/admin/users/{id}` | `users.*` | RBAC administration |

## Cron (Vercel → `/api/cron/{job}`, `Bearer CRON_SECRET`)
`outbox-relay` · `expiry` · `fup` · `provision-retry` · `payment-reconcile` · `network-reconcile` · `usage-aggregate` · `router-health` · `agent-watchdog` · `session-cleanup` · `audit-verify` · `db-maintenance`
