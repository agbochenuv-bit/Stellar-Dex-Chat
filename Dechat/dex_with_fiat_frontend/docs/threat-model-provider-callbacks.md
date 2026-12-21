# Threat Model: Provider Callbacks and Admin Reconciliation Trust Boundaries

## 1. Purpose and Scope

This document describes the trust boundaries, data flows, attacker-controlled inputs, trust assumptions, and abuse cases for the following operations in the DEX-with-Fiat backend:

- **Provider webhooks** — inbound callbacks from the fiat on/off-ramp provider (payment status, settlement, refund events).
- **Admin retry / reconciliation** — operator-initiated retries of provider callbacks and manual reconciliation of provider events against the internal audit ledger.
- **Multi-step wallet signing** — client-side signing/submission of the ordered transaction steps that settle a fiat order, including partial completion, refresh, and wallet disconnect.

The goal is to map each high-risk scenario to a **preventive control** and the **regression test** that covers it, so that changes to these code paths can be reviewed against a stable threat baseline.

Out of scope: provider-side security, general authentication of end users, and the internal ledger's double-entry invariants (covered by the ledger threat model).

## 2. Assets and Trust Boundaries

| Asset | Description | Sensitivity |
| --- | --- | --- |
| `HMAC_SECRET` | Shared secret used to verify provider webhook signatures | Critical — compromise allows forged callbacks |
| Audit ledger | Append-only record of provider events and reconciliation actions | High — financial source of truth |
| Dedupe store | Persisted set of processed event IDs | High — prevents double-crediting |
| Admin session | Authenticated operator identity for retry/reconciliation | High — grants privileged actions |
| Provider event payload | Amount, status, reference, event ID | Medium — attacker-controlled |
| Signing progress state | Per-order record of which transaction steps were signed and submitted | High — drives resume; must not skip or duplicate a step |

Trust boundaries:

1. **Provider → Backend (webhook endpoint).** Everything in the HTTP request (body, headers, query) is attacker-controlled until the signature is verified.
2. **Backend → Dedupe store.** The dedupe store is trusted only if durable and transactional with ledger writes.
3. **Admin client → Backend (admin API).** The admin session is trusted only after authentication and authorization checks; the request body is still attacker-controlled (an operator can be tricked or a session hijacked).
4. **Backend → Audit ledger.** The ledger is the trusted record; all mutations must be attributable.
5. **Wallet → Client (signing).** The wallet is trusted to sign only what it is shown; the client must treat a rejection as a distinct, non-retryable outcome and must never re-sign an already-submitted step.

## 3. Data Flows

### 3.1 Provider webhook flow

```
Provider
  │  POST /webhooks/provider  (body, X-Signature, X-Timestamp, event id)
  ▼
[1] Signature verification  ── HMAC over canonical payload + timestamp
  ▼
[2] Replay / clock-skew check ── timestamp within tolerance window
  ▼
[3] Dedupe check ── event id not already processed (durable store)
  ▼
[4] Reconciliation ── match event to internal payment intent, validate amount/status
  ▼
[5] Audit ledger append ── record event, decision, and actor=provider
  ▼
[6] Acknowledge provider (2xx only after durable commit)
```

### 3.2 Admin retry / reconciliation flow

```
Admin client
  │  POST /admin/provider-events/{id}/retry  or  /admin/reconcile
  ▼
[1] Admin session authentication + authorization (role check)
  ▼
[2] Load original event from audit ledger (read-only)
  ▼
[3] Re-run reconciliation for the referenced event
  ▼
[4] Audit ledger append ── record action, actor=admin:<id>, reason
  ▼
[5] Return result to admin
```

### 3.3 Multi-step wallet signing flow

```
Client (order settlement)
  │  load persisted signing progress for order
  ▼
[1] Determine next unsigned step ── skip steps already signed+submitted
  ▼
[2] Request signature from wallet ── user may reject
  ▼
[3] Persist step as signed ── durable, before submission
  ▼
[4] Submit signed step ── network may fail
  ▼
[5] Persist step as submitted ── durable, before advancing
  ▼
[6] Advance to next step, or finish when all steps submitted
```

On refresh or wallet disconnect the client re-enters at [1] and resumes only the missing safe step; steps already marked submitted are never re-signed or re-submitted.

## 4. Attacker-Controlled Fields

| Field | Source | Notes |
| --- | --- | --- |
| Payload body | Webhook request | Entire JSON body is untrusted until signature verified |
| Signature header (`X-Signature`) | Webhook request | Attacker can send arbitrary value |
| Timestamp header (`X-Timestamp`) | Webhook request | Used for replay window; attacker-controlled |
| Event ID / reference | Payload body | Used for dedupe; attacker can replay or forge |
| Amount | Payload body | Must be validated against internal intent |
| Status | Payload body | Must be validated against allowed transitions |
| Actor (admin) | Admin request | Identity from session, not from body; body-supplied actor must be ignored |
| Signing progress state | Client storage | Must be treated as advisory; server-side submission records are authoritative |

## 5. Trust Assumptions

| Assumption | Rationale | Failure impact |
| --- | --- | --- |
| `HMAC_SECRET` is stored in a secret manager and never logged | Prevents forgery | Forged callbacks accepted |
| Clock skew tolerance is bounded (e.g. ±5 min) | Limits replay window | Stale callbacks accepted |
| Dedupe store is durable and written in the same transaction as the ledger append | Prevents double-processing | Duplicate credit |
| Admin session integrity is enforced by the auth layer | Prevents privilege escalation | Unauthorized retry/reconciliation |
| Provider event IDs are globally unique per provider | Enables dedupe | Collisions cause missed or duplicate events |
| Signing progress is persisted durably before submission and reconciled against server state on resume | Prevents duplicate signing/submission | Double submission or skipped step |
| Wallet rejection is distinguishable from network failure | Prevents unsafe automatic retry | Re-prompting after user rejection, or silent loss on network error |

## 6. Abuse Cases and Controls

Each high-risk scenario is mapped to a preventive control and the regression test that covers it.

### 6.1 Replay of a valid webhook

- **Scenario:** Attacker captures a valid signed webhook and replays it later.
- **Control:** Timestamp header checked against a bounded clock-skew window; event ID dedupe rejects already-processed events.
- **Regression test:** `test_webhook_replay_rejected` — replays a captured payload with an old timestamp and asserts `409`/`400` and no ledger append.

### 6.2 Forged signature

- **Scenario:** Attacker sends a webhook with an invalid or missing `X-Signature`.
- **Control:** HMAC verification over canonical payload + timestamp; constant-time comparison; reject on mismatch before any state change.
- **Regression test:** `test_webhook_forged_signature_rejected` — sends tampered body with original signature and asserts `401` and no ledger append.

### 6.3 Stale signature (expired timestamp)

- **Scenario:** Attacker replays a valid signature outside the tolerance window.
- **Control:** Timestamp must be within `CLOCK_SKEW_TOLERANCE`; reject otherwise.
- **Regression test:** `test_webhook_stale_timestamp_rejected` — sends a correctly signed payload with a timestamp outside the window and asserts rejection.

### 6.4 Out-of-order status transitions

- **Scenario:** Attacker sends a `refunded` event before `settled`, or a `settled` after `refunded`.
- **Control:** Reconciliation enforces an allowed state-transition table per payment intent; invalid transitions are rejected and audited.
- **Regression test:** `test_reconciliation_rejects_invalid_transition` — sends out-of-order statuses and asserts the ledger records a rejection without mutating the intent.

### 6.5 Provider callback flood / retry storm

- **Scenario:** A misbehaving or compromised provider (or an attacker replaying signed events) floods the webhook endpoint, or the backend retries a failing provider call in a tight loop, exhausting queues and worker capacity.
- **Control:** Per-boundary capacity budgets (see §7): bounded webhook concurrency, bounded dedupe/queue depth, capped exponential backoff with jitter for outbound provider calls, and a circuit breaker that opens after consecutive failures so retries cannot amplify load. Excess inbound webhooks are shed with `429` + `Retry-After` rather than queued unboundedly.
- **Regression test:** `test_webhook_burst_backpressure` — drives a burst above the configured concurrency limit and asserts bounded queue depth, `429` shedding, and no unbounded memory growth; `test_provider_retry_storm_bounded` — injects a slow/failing provider and asserts retries stay within the backoff budget and the circuit breaker opens.

## 7. Capacity Budgets and Load Limits

Each critical service boundary has an explicit, configured capacity budget rather than an inferred one. Budgets are enforced in code and exercised by the load tests below so that slow or unavailable dependencies degrade predictably.

| Boundary | Concurrency limit | Queue bound | Timeout | Retry budget | Circuit breaker |
| --- | --- | --- | --- | --- | --- |
| Provider webhook ingestion | `WEBHOOK_MAX_CONCURRENCY` | `WEBHOOK_QUEUE_MAX` (bounded, shed with `429`) | `WEBHOOK_TIMEOUT_MS` | none inbound (provider retries); dedupe prevents reprocessing | n/a (shed at edge) |
| Event projection / indexer | `INDEXER_MAX_CONCURRENCY` | `INDEXER_QUEUE_MAX` (bounded catch-up window) | `INDEXER_TIMEOUT_MS` | capped backoff + jitter, max attempts | opens on sustained projection failures |
| Payout / provider API calls | `PROVIDER_MAX_CONCURRENCY` | `PROVIDER_QUEUE_MAX` | `PROVIDER_TIMEOUT_MS` | capped exponential backoff + jitter, max attempts | opens after `PROVIDER_CB_FAILURE_THRESHOLD` consecutive failures |
| Contract interactions | `CONTRACT_MAX_CONCURRENCY` | `CONTRACT_QUEUE_MAX` | `CONTRACT_TIMEOUT_MS` | capped backoff, no unbounded resubmission | opens on RPC/provider saturation |
| Chat API routes | `CHAT_MAX_CONCURRENCY` | `CHAT_QUEUE_MAX` | `CHAT_TIMEOUT_MS` | bounded, idempotent retries only | opens on downstream saturation |
| SSE connections | `SSE_MAX_CONNECTIONS` | bounded per-client replay buffer | `SSE_HEARTBEAT_MS` | reconnect with backoff; replay from bounded cursor | n/a (slow clients disconnected) |

Operator indicators to watch: queue depth vs. bound, shed (`429`) rate, circuit-breaker state transitions, retry attempt distribution, SSE active connections and slow-client disconnects, and indexer catch-up lag. Alerts fire when any queue approaches its bound or a breaker stays open beyond the recovery window.

### 7.1 Load and fault test profiles

Load tests use the repository-standard runner (k6 profiles) and cover burst, sustained, and slow-dependency behavior:

- **API routes** — burst and sustained profiles against chat and payout routes; assert latency SLOs and `429` shedding at the concurrency limit.
- **SSE connections** — slow-client and reconnect profiles; assert bounded replay buffers, slow clients are disconnected, and reconnects resume from a bounded cursor without unbounded memory growth.
- **Event ingestion** — indexer catch-up profile; assert bounded queue depth and catch-up lag under sustained ingestion.
- **Provider sandbox flows** — provider burst and fault-injection profiles; assert capped retries, circuit-breaker opening, and predictable degradation when the provider is slow or unavailable.

Each profile records a repeatable benchmark and baseline so regressions in capacity behavior are detectable.
