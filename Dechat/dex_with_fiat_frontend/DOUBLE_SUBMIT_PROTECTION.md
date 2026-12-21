# Double-Submit Protection Implementation

This document describes the implementation of guardrails to prevent accidental double-submit actions in the application.

## Overview

The implementation adds idempotent button disabled/loading states for critical actions, prevents duplicate form submit events, logs suppressed duplicates for diagnostics, and includes comprehensive tests for rapid-click scenarios.

## Core Implementation

### useIdempotentAction Hook

Location: `src/hooks/useIdempotentAction.ts`

A reusable React hook that provides idempotency guarantees for critical actions:

**Features:**

- Prevents duplicate submissions during configurable cooldown period (default: 2000ms)
- Tracks processing state for UI feedback
- Generates unique idempotency keys per action
- Logs suppressed duplicate attempts for diagnostics
- Handles errors gracefully

**Usage:**

```typescript
const { execute, isProcessing } = useIdempotentAction({
  cooldownMs: 2000,
  logSuppressed: true,
});

const handleSubmit = async () => {
  await execute(async (idempotencyKey) => {
    // Your action here
    await fetch('/api/endpoint', {
      headers: {
        'X-Idempotency-Key': idempotencyKey,
      },
    });
  }, 'action_name');
};
```

## Protected Components

### 1. ChatInput Component

Location: `src/components/ChatInput.tsx`

**Protection Added:**

- Prevents duplicate message submissions on rapid Enter key presses
- Prevents duplicate submissions on rapid button clicks
- Cooldown period: 1000ms
- Disables submit button while processing

**Changes:**

- Added `useIdempotentAction` hook
- Wrapped `onSendMessage` call in `executeSubmit`
- Added `isSubmitting` state to button disabled condition
- Updated loading spinner to show during submission

### 2. BankDetailsModal Component

Location: `src/components/BankDetailsModal.tsx`

**Protection Added:**

- Prevents duplicate payout confirmations
- Cooldown period: 3000ms (longer due to critical financial operation)
- Includes idempotency keys in API requests
- Disables confirm button while processing

**Changes:**

- Added `useIdempotentAction` hook
- Wrapped payout confirmation logic in `executePayoutConfirm`
- Added `X-Idempotency-Key` header to `/api/create-recipient` and `/api/initiate-transfer` requests
- Added `isPayoutProcessing` to button disabled condition

### 3. StellarFiatModal Component

Location: `src/components/StellarFiatModal.tsx`

**Protection Added:**

- Prevents duplicate deposit/withdrawal transactions
- Cooldown period: 2000ms
- Generates unique idempotency keys for blockchain transactions
- Disables action button while processing

**Changes:**

- Added `useIdempotentAction` hook (replacing manual cooldown logic)
- Wrapped transaction logic in `executeTransaction`
- Removed manual `lastActionTimestamp` checks (now handled by hook)
- Added `isTxProcessing` to button disabled condition
- Idempotency key passed to transaction handlers

## Pre-Submit Wallet Revalidation

Location: `src/components/StellarFiatModal.tsx`

Double-submit protection alone is not enough for signed XDR submissions: the
wallet account, network, or configured contract identity can change between the
moment the user confirms and the moment the signed transaction is submitted.
Immediately before submission the flow re-reads the live values and compares
them against the snapshot captured at confirmation time.

**Revalidated values:**

- Active wallet address (public key)
- Network passphrase
- Configured contract identity (contract ID)

**Behavior:**

- The snapshot is captured when the user confirms the action.
- After confirmation and immediately before submitting the XDR, the current
  wallet address, network passphrase, and contract identity are re-read.
- If any of the three values differs from the snapshot, submission is aborted
  before any XDR is sent.
- The abort surfaces a recoverable, user-facing message explaining which value
  changed and asking the user to review and retry. No transaction is submitted
  and no funds move.
- Existing financial safety properties are preserved: the idempotent action
  guard still prevents double submission, and the abort path is logged for
  audit/diagnostics without recording secrets or real user data.

**Intentional behavior change:** a submission that would previously have
proceeded with a stale wallet/network/contract identity now aborts with a
recoverable error instead of being sent. This is the intended safety property.

**Regression tests** cover the normal path (values unchanged, submission
proceeds) and the failure/recovery edge cases (wallet address changed, network
passphrase changed, contract identity changed), asserting that submission is
aborted and a recoverable message is shown.

## Transaction Recovery State Machine

Location: `src/lib/transactions/txStateMachine.ts`

A signed XDR submission is not a single atomic step. It moves through a
sequence of observable states, and a crash, reload, or wallet disconnect can
interrupt it at any point. To make recovery deterministic, transaction progress
is modeled as an explicit, persisted, typed state machine rather than an
implicit set of booleans.

### States

| State       | Meaning                                                                 |
| ----------- | ----------------------------------------------------------------------- |
| `built`     | Transaction envelope assembled, not yet signed.                         |
| `signed`    | Wallet returned a signed XDR; not yet submitted.                        |
| `submitted` | Signed XDR handed to the network; no confirmation observed yet.         |
| `pending`   | Submission acknowledged; awaiting ledger inclusion / confirmation.      |
| `confirmed` | Terminal success: transaction included and confirmed.                   |
| `failed`    | Terminal failure: proven rejection (e.g. pre-connection rejection).     |
| `expired`   | Terminal: timebounds elapsed before confirmation; must be rebuilt.      |

### Allowed transitions

```
built     -> signed | failed | expired
signed    -> submitted | failed | expired
submitted -> pending | confirmed | failed | expired
pending   -> confirmed | failed | expired
confirmed -> (terminal)
failed    -> (terminal)
expired   -> (terminal)
```

Any transition not listed above is impossible and is rejected by the machine
with a typed `InvalidTransitionError` carrying the `from` and `to` states. This
makes impossible transitions detectable in code and in tests instead of being
silently accepted.

### Persisted recovery data

Only the minimum data needed to resume or reconcile a transaction is persisted
(under a per-transaction key, e.g. `localStorage`):

- `id` — client-generated transaction id (also the idempotency key)
- `state` — current state from the table above
- `hash` — network transaction hash, once known (after `submitted`)
- `walletAddress` — public key that signed (for revalidation on resume)
- `networkPassphrase` — network the transaction targets
- `contractId` — configured contract identity at signing time
- `updatedAt` — ISO timestamp of the last transition

No secrets, signed XDR blobs, or real user data are persisted. On reload the
machine rehydrates from this record and resumes from the recorded state; a
`submitted`/`pending` record is reconciled against the network by `hash` rather
than resubmitted, preserving the double-submit protection above.

### Regression tests

Location: `src/lib/transactions/__tests__/txStateMachine.test.ts`

Tests cover:

- ✅ Normal path: `built -> signed -> submitted -> pending -> confirmed`
- ✅ Persistence round-trip: rehydrate resumes from the recorded state
- ✅ Impossible transitions rejected with `InvalidTransitionError`
- ✅ Terminal states reject all further transitions
- ✅ Failure path: `submitted -> failed` is terminal and not retried
- ✅ Expiry path: `pending -> expired` requires a rebuild, not a resubmit
- ✅ Recovery: a persisted `submitted` record reconciles by hash, never resubmits

## Offline-First Resilience and Replay Architecture

Location: `src/lib/resilience/` (offline state, cached-vs-authoritative state, stale-request guards, replay policy, persistence rules)

Network interruptions must not leave transaction UI, chat state, or payout
status ambiguous. The frontend therefore defines an explicit degraded-mode
architecture rather than relying on isolated per-component fallbacks.

### Supported read-only features while offline

When connectivity is lost the app enters an explicit **offline / read-only**
mode. The following remain available from cache:

- Viewing previously loaded chat history (read-only, no sending)
- Viewing last-known quote and transaction/payout status snapshots
- Navigating the offline shell and previously visited routes

Unavailable while offline (disabled with an explanatory banner):

- Sending chat messages
- Requesting fresh quotes
- Submitting transactions, deposits, withdrawals, or payouts
- Any action that requires authoritative server confirmation

A persistent, visible banner communicates degraded capabilities ("Offline —
showing cached data. Sending and financial actions are disabled.") and clears
only once connectivity is restored and authoritative data is refetched.

### Cached display state vs. authoritative server state

Cached data is modeled as a distinct, typed state (`source: 'cache' |
'server'`) and is never merged silently with authoritative responses. Any UI
rendering cached data is visibly labeled (e.g. "Cached — last updated
<timestamp>") so it cannot be mistaken for final status. Authoritative server
responses always supersede cached state and clear the cached label. Final
financial status (confirmed/failed/expired) is only ever shown from an
authoritative source; a cached snapshot is never presented as final.

### Stale submissions and stale async responses

- Every async request carries a monotonically increasing request id / abort
  signal; responses whose id is no longer current are discarded rather than
  applied to state.
- Quotes are bound to a request timestamp and TTL; a quote older than its TTL
  (or superseded by a newer quote request) is rejected at submit time and the
  user is asked to refresh, preventing stale-quote submissions.
- Submissions are guarded by the idempotent action hook above and by the
  pre-submit revalidation snapshot, so a stale or duplicate submission cannot
  be sent.

### What may queue and what must never queue

**May queue (explicit replay only):**

- Non-financial, idempotent user intents such as draft chat messages or
  preference updates, stored in a bounded queue with a max size and TTL.

**Must never queue implicitly:**

- Any financial action: transactions, deposits, withdrawals, payouts, or
  transfers.
- Any action whose effect depends on a quote, balance, or wallet/network
  identity captured before going offline.

Financial actions are never submitted automatically after connectivity
recovers. When connectivity returns, the user is shown that they were offline
and must explicitly re-initiate the action against fresh authoritative state
(re-fetched quote, revalidated wallet/network/contract identity).

### Explicit, scoped, bounded replay

Replay is opt-in and scoped: queued non-financial intents are surfaced to the
user with an explicit "Replay" affordance, never auto-flushed. Replay is
bounded by queue size, per-item TTL, and a max retry count; expired or
over-limit items are dropped and reported. Replay of a financial action is not
supported by design — the user must re-confirm it manually.

### Sensitive state persistence and eviction rules

- Only the minimum non-sensitive data is persisted (see the transaction
  recovery record above and the bounded replay queue).
- No secrets, private keys, signed XDR blobs, or raw credentials are ever
  written to browser storage.
- Sensitive cached state (e.g. account/balance snapshots, payout details) is
  cleared on logout, on explicit user clear, and on eviction when its TTL
  expires; the replay queue is likewise bounded and evicted by TTL/size.
- Persistence keys are namespaced and versioned so stale schema records are
  discarded on load rather than misread.

### Test plan

- Playwright offline/online transition tests: banner appears, read-only
  features work, financial actions are disabled, and no financial action is
  submitted automatically on reconnect.
- Stale response and stale quote tests: superseded responses are discarded and
  expired quotes are rejected at submit time.
- Persistence eviction and restart tests: bounded queue and sensitive cache are
  evicted by TTL/size and cleared on logout; state rehydrates correctly after
  restart.
- Explicit replay tests: safe queued intents replay only on explicit user
  action; unsafe/financial actions are never replayed implicitly.
