# Authorization Matrix

This document defines the session, account, wallet, network, and operator
boundaries that the application enforces for sensitive user and operator data.
It is the reference for issue #530 (account and wallet session isolation).

## 1. Scope keys

Every scoped resource, cache entry, and API request is bound to an explicit
scope key. A scope key is the tuple:

```
scope = (accountId, walletAddress, network, operatorSessionId)
```

| Component | Source | Notes |
| --- | --- | --- |
| `accountId` | Authenticated user session (server-issued) | Never derived from client input. |
| `walletAddress` | Connected wallet, normalized (trimmed, case-folded per chain rules) | Must match the wallet that signed the session. |
| `network` | Active chain/network identifier | Switching network invalidates wallet-bound caches. |
| `operatorSessionId` | Server-issued operator session token id | Present only for operator/admin sessions. |

A resource is only valid under the exact scope key it was created for. Any
mismatch (account, wallet, network, or operator session) must be rejected.

## 2. Cache and storage isolation

- **In-memory caches** (React state, query caches, module-level maps) are keyed
  by the full scope key. When the active scope changes, all entries for the
  previous scope are cleared or isolated under the new key.
- **Browser storage** (`localStorage`, `sessionStorage`, IndexedDB) entries for
  user-managed data (beneficiaries, watchlists, drafts) are namespaced by
  `accountId` and `walletAddress`. On logout or account switch, the previous
  scope's namespaced entries are cleared.
- **Cached requests** must carry the scope key they were issued under. A
  response whose scope key does not match the current active scope must be
discarded and must never populate another scope's cache.

## 3. Server-side enforcement

UI hiding is not authorization. Every API surface that returns or mutates
scoped data must:

1. Resolve the caller's scope from the authenticated session (not from request
   body/query parameters).
2. Verify the requested resource's owner scope matches the caller's scope.
3. Reject cross-account, cross-wallet, cross-network, and cross-operator
   access with `403` (or `404` where existence must not be disclosed).

Resources include beneficiaries, watchlists, transaction history, admin
operator actions, and any cached view served from the server.

## 4. Storage and API audit

| Surface | Account identifier | Lifetime | Clearing behavior |
| --- | --- | --- | --- |
| Auth session cookie/token | `accountId` | Until expiry or logout | Cleared on logout; rotated on account switch. |
| Beneficiary storage | `accountId` + `walletAddress` | Until user deletes or logs out | Cleared on logout/account switch. |
| Watchlist storage | `accountId` + `walletAddress` | Until user deletes or logs out | Cleared on logout/account switch. |
| Query/request cache | Full scope key | Session lifetime | Cleared on any scope change. |
| Operator session | `operatorSessionId` | Until expiry or logout | Cleared on logout; never shared across accounts. |

API responses must not include account identifiers belonging to another scope,
and logs must not persist raw account identifiers beyond operational need.

## 5. Logout, account switch, and stale requests

- **Logout** clears the auth session, all scope-namespaced browser storage, and
  all in-memory caches for the active scope.
- **Account switch** performs a full scope transition: cancel in-flight
  requests, clear caches, and re-key storage to the new account.
- **Wallet/network switch** invalidates wallet-bound caches and cancels
  in-flight requests bound to the previous wallet or network.
- **Stale async responses**: every request captures the scope key at issue
  time. On resolution, if the captured scope no longer matches the active
  scope, the response is discarded. Abort controllers are used to cancel
  in-flight requests on scope change.
- **Concurrent tabs**: scope changes broadcast via `storage` events so other
  tabs clear their caches and cancel stale requests. A tab whose scope no
  longer matches the persisted active scope must not render or write scoped
  data.

## 6. Test coverage

- Browser tests for account, wallet, and network switching.
- API authorization tests for cross-account and cross-wallet access.
- Cache and storage tests verifying clearing on scope change.
- Concurrency tests for stale async responses and concurrent tabs.
