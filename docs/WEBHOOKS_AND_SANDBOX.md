# Integration webhooks and sandbox payout API

Synthetic examples only. Covers #476–#479, building on
`docs/SANDBOX_PAYOUT_TESTING.md` (sandbox lifecycle suite) without
duplicating it.

## Webhook subscription console (#476)
`GET/POST/PATCH/DELETE /api/integrations/webhooks` plus the
`WebhookSubscriptionConsole` component. Workspace owner/admin roles are
enforced server-side; viewers/members are read-only. Endpoints must be
https, must not resolve to private/loopback hosts, and stay paused until
the integrator echoes the verification token (endpoint ownership).
Supported events: `payout.quoted|initiated|succeeded|failed|reversed`.
Payloads carry payout lifecycle metadata only — no bank details or
secrets. Delivery is at-least-once, signed, bounded retries with
backoff; deduplicate on event ID.

## Delivery history (#477)
`GET /api/integrations/webhooks/deliveries?page=&pageSize=` —
workspace-scoped, paginated (max 100/page), 90-day retention bound,
response bodies redacted by default, `pending_retry` distinguished from
`terminal_failure` (after 8 attempts).

## Safe replay (#478)
`POST /api/integrations/webhooks/deliveries` with
`{action:"replay", deliveryId, actor, reason}`. Terminal deliveries
only; event ID and payload version are preserved; actor and reason are
recorded; replay is rate-limited per workspace (10/hour). Replay only
re-enqueues delivery — it has no payout dependency, so payout side
effects cannot be repeated.

## Sandbox payout API (#479)
`POST /api/integrations/sandbox/payouts` with an `sbx_` credential in
`x-sandbox-credential` and actions `quote`, `initiate`, `callback`,
`status`, `reset`. Production credentials are refused here, and
`assertNotSandboxCredential` refuses sandbox credentials on production
paths. Records are synthetic, workspace-isolated, and resettable per
workspace with no cross-environment side effects.

## Payout saga recovery and reconciliation (#529)

### Saga steps, compensation, and recovery rules
A payout is a durable saga with ordered steps. Each step records its
provider reference and attempt history (never credentials) so recovery
is driven by provider truth and persisted state, not optimistic UI.

| Step | Provider reference | Compensation / recovery rule |
| --- | --- | --- |
| `quote` | quote ID | Expire/re-quote; safe to automate while unexpired. |
| `recipient` | recipient ID | Reuse existing recipient; create is idempotent per payout. |
| `transfer` | transfer ID | Never auto-recreate; reconcile against provider state. |
| `callback` | event ID | Deduplicate on event ID; receipt alone never marks success. |
| `notification` | delivery ID | Re-enqueue only; no payout side effects. |

### Uncertainty states and reconciler ownership
States are `pending`, `uncertain`, `recovered`, `failed`, and `terminal`.
A transfer whose provider outcome is unknown (timeout, ambiguous error,
out-of-order or missing callback) stays `uncertain` and is owned by the
reconciler, which polls provider state until it resolves to `recovered`
(success confirmed by provider) or `failed`/`terminal`. The UI renders
these states distinctly and never infers success from event receipt.

### Callbacks, retries, and escalations
Provider callbacks are advisory: they trigger reconciliation but cannot
transition an operation to success on receipt alone. Duplicate callbacks
and replayed webhooks are harmless (idempotent on event ID). Automatic
retries are bounded with backoff; once the bound is exhausted the saga
escalates to operator action.

### Operator controls
Safe to automate: quote refresh, recipient reuse, notification re-enqueue,
and reconciler polling. Require operator action: transfer replay,
manual resolution of `uncertain` transfers, and any state override.
Operator replay actions are authenticated (owner/admin only), audited
(actor + reason recorded), and idempotent — replaying cannot repeat
payout side effects.
