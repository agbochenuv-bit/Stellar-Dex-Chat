# Provider Credential Rotation & Recovery Runbook

## Overview
This runbook defines the policies, operational lifecycle, and runtime architecture for rotating payment provider credentials (such as Paystack API secret keys and webhook signing secrets) without interrupting in-flight payouts.

## Acceptance Criteria & Architecture Alignment (Issue #105)
- **Secret Ownership**: Platform Engineering & Security Operations team.
- **Secret Storage**: Dedicated Secrets Manager (e.g. AWS Secrets Manager, HashiCorp Vault) injected into runtime environment variables. Never stored in source code or client bundles.
- **Rotation Cadence**:
  - Regular cadence: Every 90 days.
  - Emergency cadence: Immediate upon suspect credential exposure or personnel offboarding.
- **Environment Separation**:
  - Strict isolation between Sandbox (`sk_test_*`) and Production (`sk_live_*`).
  - Production keys are strictly prohibited in local/CI test suites (enforced via `assertSandboxSecretKey`).
- **Revocation**:
  - Bounded overlap window (72 hours default) during which retiring keys remain valid for status reconciliation and webhook verification.
  - Revocation only occurs after verifying that zero in-flight payout intents remain un-reconciled under the retired key.

---

## Unified Secret Classification (Issue #531)

Every secret in the system is classified by owner, purpose, environment scope, lifetime, and revocation method. This table is the single source of truth for secret ownership across development, CI, preview, and production.

| Secret | Owner | Purpose | Environments | Lifetime | Revocation Method |
| --- | --- | --- | --- | --- | --- |
| `PAYSTACK_SECRET_KEY` | Platform Engineering | Outbound provider API calls (verify, recipient, transfer) | dev, ci, preview, prod | 90 days (regular) / immediate (emergency) | Provider dashboard revoke after overlap drain |
| `PAYSTACK_PREVIOUS_SECRET_KEY` | Platform Engineering | Overlap-window reconciliation & webhook verification | preview, prod | Bounded overlap (72h default) | Remove from config after drain; provider revoke |
| `PAYSTACK_WEBHOOK_SECRET` | Platform Engineering | Inbound webhook signature verification | dev, ci, preview, prod | 90 days (regular) / immediate (emergency) | Provider dashboard revoke after overlap drain |
| `PAYSTACK_PREVIOUS_WEBHOOK_SECRET` | Platform Engineering | Overlap-window webhook signature verification | preview, prod | Bounded overlap (72h default) | Remove from config after drain; provider revoke |
| `SIGNING_KEY` | Security Operations | Internal request/evidence signing | preview, prod | 90 days (regular) / immediate (emergency) | Rotate via keyring; revoke old key after overlap |
| `SIGNING_PREVIOUS_KEY` | Security Operations | Overlap-window signature verification | preview, prod | Bounded overlap (72h default) | Remove from config after drain |
| `DATABASE_URL` | Platform Engineering | Persistence connection (contains credentials) | dev, ci, preview, prod | 90 days (regular) / immediate (emergency) | Rotate DB user password; revoke old credential |
| `JWT_SECRET` | Security Operations | Session token signing | dev, ci, preview, prod | 90 days (regular) / immediate (emergency) | Rotate secret; invalidate sessions |
| `ENCRYPTION_KEY` | Security Operations | At-rest field encryption | preview, prod | 180 days (regular) / immediate (emergency) | Re-encrypt with new key; revoke old key |

**Rules:**
- No secret may exist without an owner, purpose, environment scope, lifetime, and revocation method recorded above.
- Production secrets (`sk_live_*`, prod DB/JWT/encryption keys) are never permitted in dev, CI, or preview environments.
- Secret material must never appear in logs, issue evidence, diagnostic payloads, or test fixtures.

---

## Credential Keyring & Versioning

The application implements a versioned credential keyring in `src/lib/payout/credentialManager.ts`:

1. **Active Credential (`PAYSTACK_KEY_VERSION`, default `v1`)**:
   - Used for all new outbound provider calls (`verifyAccount`, `createRecipient`, `initiateTransfer`).
   - Every newly created transfer records `credentialVersion` in its `TransferStatusRecord`.
2. **Retiring Credential (`PAYSTACK_PREVIOUS_KEY_VERSION`, e.g. `v0`)**:
   - Maintained in the keyring during the bounded overlap window.
   - Used to recover transfer status for in-flight intents that were initiated under the previous key.
   - Validated against incoming webhook signatures so in-flight settlements signed with the older key are authenticated seamlessly.
3. **Audit & Logging Policy**:
   - Telemetry and server logs **MUST ONLY** record `{ credentialVersion: 'v1' }`.
   - Secret material (`sk_live_*`, `sk_test_*`, bearer tokens) is strictly stripped and never logged.

---

## Startup Validation & Fail-Closed Behavior

At process startup the runtime validates required secrets for the active environment and exposes **only non-secret validation status** (e.g. `{ secret: 'PAYSTACK_SECRET_KEY', status: 'ok' | 'missing' | 'ambiguous' }`). Secret values are never emitted in startup diagnostics.

- **Missing required secret**: startup reports `missing` and privileged endpoints (payouts, reconciliation, admin) fail closed with a non-secret error.
- **Ambiguous configuration** (e.g. active and previous key versions collide, or a production key is detected in a non-production environment): startup reports `ambiguous` and privileged endpoints fail closed.
- **Non-privileged endpoints** may continue to serve read-only traffic while validation status is surfaced for operators.

---

## Step-by-Step Rotation Runbook

### Phase 1: Pre-Rotation Validation
1. Verify sandbox functionality using test keys.
2. Confirm current active key status and inventory outstanding pending transfers in `transferStore`.

### Phase 2: Staging New Key in Secrets Manager
1. Generate new API key pair (`KEY_NEW`, version `v2`) in provider dashboard.
2. Update environment configuration:
   - `PAYSTACK_SECRET_KEY` = `<KEY_NEW>`
   - `PAYSTACK_KEY_VERSION` = `v2`
   - `PAYSTACK_PREVIOUS_SECRET_KEY` = `<KEY_OLD>`
   - `PAYSTACK_PREVIOUS_KEY_VERSION` = `v1`
3. Deploy application. The runtime now automatically:
   - Directs all new transfers through `v2`.
   - Reconciles existing in-flight transfers using `v1`.
   - Accepts webhooks signed by either `v1` or `v2`.

### Phase 3: Draining In-Flight Payouts
1. Monitor reconciliation metrics until all transfers initiated under `v1` reach terminal state (`success`, `failed`, `reversed`, or `cancelled`).
2. If transfers stall due to provider latency, trigger reconciliation via `/api/admin/reconciliation` using `v1`.

### Phase 4: Revocation of Old Key
1. Once all `v1` intents have reconciled, revoke `KEY_OLD` in the provider dashboard.
2. Remove `PAYSTACK_PREVIOUS_SECRET_KEY` from configuration during next deployment.

---

## Webhook Signing Key Rotation (Overlap)

Webhook signing secrets follow the same dual-secret overlap model:

1. Generate a new webhook signing secret in the provider dashboard.
2. Set `PAYSTACK_WEBHOOK_SECRET` = `<NEW>` and `PAYSTACK_PREVIOUS_WEBHOOK_SECRET` = `<OLD>`.
3. Deploy. Inbound webhooks are verified against the active secret first, then the previous secret during the overlap window.
4. Once the overlap window elapses and no webhooks are observed under the old secret, remove `PAYSTACK_PREVIOUS_WEBHOOK_SECRET` and revoke the old secret in the provider dashboard.

---

## Emergency Rotation & Provider Revocation

When a secret is suspected compromised:

1. **Immediately revoke** the compromised credential in the provider dashboard (do not wait for overlap drain).
2. Generate a replacement credential and stage it in the Secrets Manager.
3. Deploy with the new credential as active. If in-flight transfers exist under the compromised key, reconcile them manually via provider support or the reconciliation endpoint using the new key.
4. Record the incident, revocation timestamp, and affected credential version in the security audit log (non-secret metadata only).
5. Rotate any dependent secrets (e.g. webhook signing secret) that may have been exposed alongside the compromised credential.

---

## Fallback: Providers Without Bounded Overlap
For providers that support only a single active key at any time:
1. Schedule a planned maintenance window (off-peak hours).
2. Drain in-flight payouts or wait until active queue reaches zero.
3. Generate new key, immediately update environment configuration, and test status endpoint.
4. Run automated reconciliation sweep for any intents that completed across the transition threshold.
