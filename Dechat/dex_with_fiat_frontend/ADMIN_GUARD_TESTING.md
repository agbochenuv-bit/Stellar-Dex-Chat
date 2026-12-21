# AdminGuard test coverage

The AdminGuard authorization boundary is covered by
`src/components/__tests__/AdminGuard.test.tsx`.

The suite verifies the protected-content behavior for an allowed administrator,
an unauthenticated visitor, a malformed address, and a non-admin address. Run
the focused suite with:

```bash
npm run test -- src/components/__tests__/AdminGuard.test.tsx
```

This document records the coverage requested in issue #595 and gives
maintainers a direct CI-equivalent command for reviewing it.

---

# Authorization and privilege regression matrix

This matrix is the single executable source of truth for sensitive actions
across roles and trust boundaries (issue #535). Every sensitive action must
appear here **and** in the executable policy fixture
(`src/lib/auth/__tests__/authorization-matrix.test.ts`). Adding a privileged
action without updating both the matrix and the fixture fails the regression
suite.

## Roles

| Role        | Description                                                        |
| ----------- | ------------------------------------------------------------------ |
| `admin`     | Contract admin / operator with pause, recovery, and payout control |
| `operator`  | Runs operational flows (payout retry/release) under dual control   |
| `integrator`| API credential holder integrating against the backend              |
| `user`      | End user acting on their own wallet and data                       |
| `anonymous` | Unauthenticated caller                                             |

## Enforcement layers

- **on-chain** — enforced by the Soroban contract (authoritative).
- **backend** — enforced by API authentication/authorization middleware.
- **frontend-only** — UX guard only; **never** an authorization boundary.

> Frontend guards (e.g. `AdminGuard`) are **UX affordances, not
authorization**. They hide or disable UI for convenience; the backend and
contract must independently reject unauthorized calls. Any action marked
`frontend-only` below is explicitly *not* a security control.

## Matrix

| Action                          | admin | operator | integrator | user | anonymous | Enforcement   |
| ------------------------------- | ----- | -------- | ---------- | ---- | --------- | ------------- |
| `contract.pause`                | allow | deny     | deny       | deny | deny      | on-chain      |
| `contract.unpause`              | allow | deny     | deny       | deny | deny      | on-chain      |
| `contract.set_admin`            | allow | deny     | deny       | deny | deny      | on-chain      |
| `payout.retry`                  | allow | allow    | deny       | deny | deny      | backend       |
| `payout.release`                | allow | allow    | deny       | deny | deny      | backend       |
| `payout.override`               | allow | allow    | deny       | deny | deny      | backend       |
| `api.issue_credential`          | allow | deny     | deny       | deny | deny      | backend       |
| `api.read_own_data`             | allow | allow    | allow      | allow| deny      | backend       |
| `api.integration_webhook`       | allow | deny     | allow      | deny | deny      | backend       |
| `ui.admin_dashboard`            | allow | deny     | deny       | deny | deny      | frontend-only |
| `ui.payout_controls`            | allow | allow    | deny       | deny | deny      | frontend-only |

## Negative / trust-boundary tests

The regression suite asserts expected denials for:

- **Spoofed identity** — a caller claiming another role/address is denied.
- **Missing credentials** — anonymous or credential-less calls are denied.
- **Wrong network** — calls against a non-matching network/contract are denied.
- **Stale admin configuration** — a previously-authorized admin removed from
  configuration is denied after the change takes effect.

## Contract / API agreement

For every supported role, the contract and API authorization outcomes must
agree. The fixture cross-checks the on-chain and backend expectations so a
divergence fails CI.

## Changing access

Any change to who may perform an action requires updating **both** this
document and the executable policy fixture in the same change. Unlisted or
newly privileged actions fail the suite until they are added to both.

---

# Emergency pause & recovery operator drill

This drill is a repeatable testnet/local-network rehearsal for the emergency
pause and recovery path (issue #191). It pauses the contract, confirms that
mutations are blocked while read-only views remain available, verifies that
queued liabilities are preserved, and rehearses authorized recovery. Run it
against a local network or testnet — never against mainnet.

## Preconditions

- A deployed contract instance on a local network or testnet.
- The operator holds the admin key authorized to pause/unpause.
- At least one queued liability exists (e.g. a pending payout) so the drill can
  confirm it survives the pause.

## Drill steps

1. **Snapshot state.** Record the current queued liabilities and any balances
   you intend to compare after recovery.
2. **Pause (authorized).** Submit the pause as the admin. Expect success and a
   paused state on the contract.
3. **Confirm blocked mutations.** Attempt a state-changing call (e.g. enqueue a
   payout or release funds). Expect the call to be rejected while paused and
   confirm no state change occurred.
4. **Confirm views remain available.** Call read-only views (balances, queued
   liabilities, paused flag). Expect them to succeed and return the pre-pause
   data.
5. **Verify queued liabilities.** Confirm the queued liabilities recorded in
   step 1 are unchanged and still present while paused.
6. **Unauthorized attempts (failure cases).** Attempt pause and unpause as a
   non-admin. Expect both to be rejected with no state change.
7. **Recover (authorized unpause).** Submit the unpause as the admin. Expect
   success and a resumed state.
8. **Confirm recovery.** Re-run the queued-liability view and confirm the
   liabilities are intact and can now be processed; confirm mutations succeed
   again.

## Expected outcomes

| Step | Actor      | Expected result                          |
| ---- | ---------- | ---------------------------------------- |
| 2    | admin      | pause succeeds, contract paused          |
| 3    | any        | mutation rejected, no state change       |
| 4    | any        | read-only views succeed                  |
| 5    | any        | queued liabilities unchanged             |
| 6    | non-admin  | pause/unpause rejected, no state change  |
| 7    | admin      | unpause succeeds, contract resumed       |
| 8    | any        | liabilities intact, mutations succeed    |

## Regression coverage

The focused regression tests cover the normal pause/recovery path plus the
failure and authorization edge cases above (blocked mutations while paused,
read-only views during pause, preserved queued liabilities, and rejected
unauthorized pause/unpause). Run them with the contract test command used in
CI (see `.github/workflows/contracts.yml`).

---

# Threat Model & Abuse-Case Register

- **Document version:** `TM-1.0.0`
- **Status:** Published
- **Owner:** Security (reviewed with contract, frontend, and API owners)
- **Scope:** browser, wallet, API, model provider, Soroban, payout provider
- **Excludes:** operational secrets (keys, tokens, credentials, endpoints with
  embedded auth). No secret material is recorded in this document.

## Change history

| Version | Date       | Author   | Summary of change                                   |
| ------- | ---------- | -------- | --------------------------------------------------- |
| 1.0.0   | 2024-01-01 | Security | Initial published threat model and abuse-case register |

Review triggers (a new revision is required when any of these occur):

- A new trust boundary is introduced (new service, new external provider).
- A new payout provider or payout rail is added.
- A Soroban contract upgrade or new contract is deployed.
- A change to signing, admin authorization, tool routing, or webhook handling.
- A new model provider or change to model-provider data handling.

## Trust boundaries

| Boundary | Component | Trust level | Notes |
| -------- | --------- | ----------- | ----- |
| B1 | Browser (frontend) | Untrusted | User-controlled; all input validated server-side |
| B2 | Wallet | Untrusted | Signs user intent; never trusted for authorization |
| B3 | API | Trusted | Enforces auth, quotas, and admin guards |
| B4 | Model provider | Semi-trusted | External; receives only routed prompt data |
| B5 | Soroban | Trusted (on-chain) | Contract state is authoritative for settlement |
| B6 | Payout provider | Semi-trusted | External; receives payout instructions only |

## Sensitive data & authority flows

### Signing

- **Data:** user key material stays in the wallet (B2); the browser (B1) only
  receives signed payloads.
- **Authority:** signing authority is held by the wallet; the API (B3) verifies
  signatures and never holds private keys.
- **Control:** signature verification on the API before any state change.

### Admin actions

- **Data:** admin identity/address.
- **Authority:** admin authority is enforced by `AdminGuard`
  (`src/components/__tests__/AdminGuard.test.tsx`).
- **Control:** allow-list check; unauthenticated, malformed, and non-admin
  addresses are denied.

### Tool routing

- **Data:** user prompts and tool arguments.
- **Authority:** the API (B3) decides which tools are invoked; the model
  provider (B4) only proposes.
- **Control:** server-side tool allow-list and per-user quota enforcement
  (`src/lib/ai/quota.ts`).

### Webhooks

- **Data:** provider callbacks and event payloads.
- **Authority:** webhook handlers act on behalf of external providers.
- **Control:** signature/authenticity verification before processing; reject
  unverified payloads.

### Payout

- **Data:** payout instructions and amounts.
- **Authority:** payout is initiated by the API (B3) and settled via Soroban
  (B5) / payout provider (B6).
- **Control:** admin authorization plus on-chain settlement as source of truth.
  High-risk manual payout actions (retry, release, override) additionally
  require **dual control**: an independent reviewer must approve the action
  before it executes (see "Dual control for high-risk payout actions").

## Abuse-case register

| ID  | Abuse case | Impact | Likelihood | Controls | Owner | Residual risk |
| --- | ---------- | ------ | ---------- | -------- | ----- | ------------- |
| AC1 | Unauthorized admin action | High | Low | `AdminGuard` allow-list; tests in `AdminGuard.test.tsx` | Frontend | Low |
| AC2 | Quota bypass / resource abuse | Medium | Medium | Per-user quota in `src/lib/ai/quota.ts`; usage metrics in `src/lib/ai/usage-metrics.ts` | API | Low |
| AC3 | Forged webhook triggers payout | High | Low | Webhook authenticity verification; admin authorization | API | Low |
| AC4 | Prompt/tool data leakage to model provider | Medium | Medium | Server-side tool routing; minimal prompt data | API | Medium |
| AC5 | Signature replay on signing flow | High | Low | Signature verification on API before state change | Contract | Low |
| AC6 | Payout provider compromise | High | Low | On-chain settlement (Soroban) as source of truth | Contract | Medium |
| AC7 | Single-actor abuse of high-risk manual payout action (retry/release/override) | High | Low | Dual control: independent reviewer approval; self-approval blocked; requester/approver/reason/before-after persisted | API | Low |

## Mitigation links

- AC1 → `src/components/__tests__/AdminGuard.test.tsx`
- AC2 → `src/lib/ai/quota.ts`, `src/lib/ai/usage-metrics.ts`
- AC3 → webhook verification (tracked follow-up
