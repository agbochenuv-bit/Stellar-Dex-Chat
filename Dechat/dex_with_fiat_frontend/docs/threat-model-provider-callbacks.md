# Threat Model: Provider Callbacks and Payout Saga Recovery

This document defines the trust boundaries, saga states, reconciliation rules, and operator controls for distributed payout recovery (issue #529). It complements `docs/WEBHOOKS_AND_SANDBOX.md` and `docs/operations/dead-letter-replay.md`.

## 1. Trust boundaries

- **Provider is the source of truth.** Local optimistic state (UI, in-memory flags, event receipt) is never authoritative for terminal payout outcomes.
- **Callbacks are untrusted input.** A webhook/callback proves only that an event was delivered, not that a transfer succeeded. Signature verification authenticates the sender, not the outcome.
- **Credentials never leave the server.** Provider API keys, signing secrets, and auth tokens are stored server-side only and are never persisted in saga records, logs, or returned to clients. Saga records persist only opaque provider references (e.g. `provider_transfer_id`, `provider_recipient_id`) and attempt metadata.

## 2. Saga steps

Each payout operation is a durable saga with explicit steps:

1. `quote` — create/confirm quote with provider.
2. `recipient` — create or resolve payout recipient.
3. `transfer` — initiate transfer with provider.
4. `callback` — receive and verify provider events.
5. `notify` — notify the user of the final state.

Each step records: status, attempt count, last error class, provider reference (if any), and timestamps. Steps are idempotent and keyed by an idempotency key derived from the operation ID.

## 3. States

Operations must be representable distinctly in the UI and API:

- `pending` — step in progress, no provider outcome yet.
- `uncertain` — provider outcome unknown (timeout, ambiguous response, missing callback, API inconsistency). Enters reconciliation.
- `recovered` — reconciliation confirmed the provider outcome and local state was corrected.
- `failed` — provider confirmed failure or compensation completed.
- `terminal` — final success confirmed by provider truth (not by event receipt alone).

## 4. Compensation and recovery rules

- **quote**: safe to retry automatically (bounded). Expired quotes are re-quoted, not reused.
- **recipient**: safe to retry automatically; duplicate creation is resolved by provider lookup before retry.
- **transfer**: never blindly retried. Before any retry, reconcile against provider state using the persisted idempotency key and provider reference. If the provider reports the transfer exists, adopt its state instead of re-initiating.
- **callback**: duplicate and replayed events are harmless — events are deduplicated by provider event ID and processed idempotently. Out-of-order events never regress a terminal state.
- **notify**: safe to retry automatically; notifications are derived from reconciled state, never from optimistic state.

## 5. Callback handling rules

- A callback **cannot** transition an operation to `terminal`/success based only on event receipt.
- On receipt, the handler verifies the signature, deduplicates by event ID, and then **reconciles** the operation against provider state before applying any terminal transition.
- Unknown or ambiguous outcomes remain `uncertain` and are enqueued for reconciliation.
- Replayed webhooks and duplicate callbacks are no-ops once the event ID has been processed.

## 6. Reconciliation

- A reconciler owns transitions out of `uncertain` and verifies `terminal`/`failed` claims against provider state.
- Reconciliation is driven by provider truth (transfer lookup by provider reference / idempotency key), not by UI state or event receipt.
- Bounded automatic retries apply with backoff; after the retry budget is exhausted, the operation is escalated to operator action.

## 7. Operator controls and authorization

- **Safe to automate:** quote retry, recipient retry, notification retry, reconciliation polling, deduplication.
- **Requires operator action:** manual replay of a dead-lettered callback, forced re-reconciliation after escalation, and any state override.
- Operator replay actions must be:
  - **Authenticated** — restricted to authorized operator roles; cannot be invoked by end users or unauthenticated callers.
  - **Audited** — every replay records actor, operation ID, reason, and timestamp.
  - **Idempotent** — replaying the same event or operation twice produces the same result and does not double-apply transitions.
- Operator controls cannot bypass authorization checks or the reconciliation requirement.

## 8. Test coverage expectations

- Deterministic provider scenario matrix (success, timeout, ambiguous, failure, duplicate, out-of-order).
- Crash/restart and long-running operation tests verifying durable saga resumption.
- Callback replay, out-of-order callback, and API inconsistency tests.
- Authorization tests confirming operator recovery controls reject unauthorized callers and are audited and idempotent.
