# Offline-First Frontend Resilience & Replay Architecture

This document defines the degraded-mode behavior for the transaction UI, chat state,
quote display, and payout status. It is the contract that the frontend implements
when connectivity is interrupted or restored.

## 1. Supported read-only features while offline

When the browser reports `navigator.onLine === false` (or a request fails with a
network error), the app enters **degraded / read-only mode**:

| Feature | Offline behavior |
| --- | --- |
| Chat history | Read-only from local cache. Composer is disabled with an explicit "Offline — sending disabled" notice. |
| Transaction list / detail | Read-only from local cache. |
| Payout status | Read-only from local cache. |
| Quote display | Last known quote is shown, clearly marked **stale** and non-actionable. |
| New transaction / swap / payout submission | Disabled. Never queued implicitly. |

A persistent banner communicates degraded capabilities: *"You are offline. Showing
cached data. Sending, quoting, and financial actions are disabled until you
reconnect."* The banner is driven by a single connectivity store so every surface
reports the same state.

## 2. Cached display state vs. authoritative server state

Every piece of state carries an explicit provenance tag:

- `authoritative` — fetched from the server during the current session and not
  invalidated.
- `cached` — restored from local persistence or retained across a failed refresh.
- `stale` — cached and older than its freshness window (quotes, payout status).

Rules:

- Cached data is **visibly labeled** (e.g. a "Cached" chip and a timestamp) and
  must never be rendered with the same visual treatment as authoritative final
  status.
- Final financial statuses (settled, paid out, failed) are only shown as final
  when `authoritative`. A cached final status is rendered as *"Last known: …
  (cached)"*.
- On reconnect, cached entries are revalidated against the server before the
  label is cleared.

## 3. Stale submissions and stale async responses

- **Request epochs:** each connectivity transition and each user-initiated
  refresh increments a monotonic epoch. Async responses carrying an older epoch
  are discarded rather than applied to state.
- **Stale quotes:** a quote is bound to the inputs that produced it. If inputs
  change or the quote exceeds its TTL, it is marked `stale` and the submit
  control is disabled until a fresh quote is fetched.
- **Stale submissions:** a submit action captures the quote/epoch it was built
  from. If the epoch or quote changes before the request is sent, the submission
  is aborted and the user is asked to review the refreshed values.
- **In-flight on disconnect:** requests that fail due to lost connectivity are
  surfaced as *failed*, never silently retried.

## 4. What may queue vs. what must never queue

**May queue (explicit replay only):**

- Non-financial, idempotent user actions: chat message drafts, read receipts,
  UI preference sync, and marking notifications as read.

**Must never queue implicitly:**

- Any financial action: transaction submission, swap, payout request, withdrawal,
  or quote acceptance.
- Any action whose effect depends on a price, balance, or quote.

Financial actions are **never** submitted automatically after connectivity
recovery. When the user reconnects, the UI shows an explicit prompt: *"You have
unsent actions. Review and replay?"* Financial actions are excluded from replay
and must be re-initiated by the user against a fresh quote.

## 5. Explicit, scoped, bounded replay

- Replay is **explicit**: triggered only by a user action, never automatically.
- Replay is **scoped**: only actions in the allow-list above are eligible; each
  replay item is shown to the user before it is sent.
- Replay is **bounded**: the queue is capped (default 50 items) and each item has
  a TTL (default 24h). Items beyond the cap or TTL are dropped with a notice.
- Replay is **idempotent**: each queued item carries a client-generated id so a
  duplicate send is a no-op on the server.

## 6. Sensitive state: persistence and eviction

- **Never persisted:** private keys, seed phrases, auth tokens, full card/account
  numbers, and raw quote signatures.
- **Persisted with encryption:** cached chat messages, transaction/payout
  summaries, and the replay queue are stored encrypted at rest (Web Crypto,
  key derived per session) and are cleared on logout.
- **Eviction rules:**
  - On logout: all cached and queued state is cleared.
  - On schema/version mismatch: cache is discarded and refetched.
  - On TTL expiry: stale entries are evicted on next read.
  - On storage quota pressure: oldest cached entries are evicted first; the
    replay queue is evicted last.
- A "Clear local data" control is available in settings and clears all persisted
  state immediately.

## 7. Test plan

- **Playwright offline/online transitions:** go offline, verify banner and
  disabled controls; go online, verify revalidation and label clearing.
- **Stale response / stale quote:** resolve an older-epoch response after a
  newer one and assert it is discarded; mutate quote inputs and assert submit is
  disabled until refresh.
- **Persistence eviction and restart:** reload the app offline and assert cached
  data is labeled; assert logout and TTL expiry clear persisted state.
- **Explicit replay:** queue a chat draft offline, reconnect, assert no automatic
  send and that replay requires confirmation; assert financial actions are never
  queued or replayed.
