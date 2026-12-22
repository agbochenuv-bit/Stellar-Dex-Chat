# Release-Time Secret Scanning

This repository runs a zero-disclosure secret scan on pull requests, scheduled
audits, and published releases. The scanner is implemented in
`tools/secret_scanner.py` and uses only the Python standard library.

## What is scanned

| Trigger | Scope |
| --- | --- |
| Pull request | Full committed tree, `.env.example`/`.env.sample`/`.env.template` files, and added lines in the PR commit range |
| Weekly schedule / manual dispatch | Full committed tree and environment example files |
| Published release | Published release assets, including CycloneDX SBOMs, provenance files, and archives |

The scanner recognizes Stellar seeds, PEM private keys, GitHub tokens, AWS
credentials, payment-provider secrets, Google API keys, Slack tokens, and
high-entropy credential assignments. Binary files, lockfiles, and ignored build
directories are skipped. Archive members are read in memory with path-traversal
and symlink entries rejected; nothing is extracted to disk.

## Output policy

Findings contain only:

- rule id, severity, and description
- repository-relative location and line number
- a `sha256:<digest>` fingerprint
- the redacted value length

Detected values, source lines containing them, and partial prefixes or suffixes
are never printed to stdout, stderr, JSON reports, or log files. Plaintext
values are discarded after fingerprinting.

## Secret classification and ownership

Every secret in this repository is classified by owner, purpose, environment
scope, lifetime, and revocation method. The canonical inventory lives in
`docs/PROVIDER_CREDENTIAL_ROTATION.md`; the scanner enforces that no secret
material is committed, logged, or attached to issue evidence.

| Class | Examples | Owner | Environment scope | Lifetime | Revocation method |
| --- | --- | --- | --- | --- | --- |
| Provider credentials | Payment-provider API keys, Stellar signing keys | `@leojay-net` | dev, CI, preview, production | 90 days, overlap window | Provider dashboard revoke + secret store update |
| Webhook signing keys | Inbound/outbound webhook HMAC keys | `@leojay-net` | preview, production | 90 days, overlap window | Rotate key, keep previous key active until overlap ends, then revoke |
| Environment secrets | Database URLs, session secrets, JWT signing keys | `@leojay-net` | dev, CI, preview, production | 180 days | Secret store rotation + deployment restart |
| CI-only tokens | Release publishing, registry tokens | `@leojay-net` | CI | 30 days | GitHub Actions secret rotation |

Secrets must never be committed to the repository, pasted into issues or PRs,
or included in test fixtures. Synthetic fixtures must use clearly fake values
and be covered by a fingerprint-based exception.

## Rotation and overlap

Provider credentials and webhook signing keys support dual-secret transitions:

1. Issue the replacement credential/key at the provider and store it alongside
the current value (for example `PROVIDER_API_KEY_NEXT` or
`WEBHOOK_SIGNING_KEY_NEXT`).
2. Deploy with both values present. Startup validation reports only non-secret
status (present/absent/ambiguous) and fails closed for privileged operations
when the active credential is missing or ambiguous.
3. Verify traffic succeeds with the new credential while the previous one
remains valid.
4. Promote the new value to the primary slot, remove the previous value, and
revoke it at the provider once the overlap window has elapsed.

Overlap windows must be documented in `docs/PROVIDER_CREDENTIAL_ROTATION.md` and
must not exceed the provider's maximum dual-key lifetime.

## Startup validation

Startup validation checks required secrets for the target environment and
exposes only non-secret status: rule/class name, environment, and
`present`/`absent`/`ambiguous`. It never prints values, prefixes, or lengths.
Privileged endpoints fail closed when a required credential is absent or when
both primary and next values are set without a documented overlap.

## Exception policy

False positives are handled through `.github/secret-scan-exceptions.json`, whose
schema is `.github/secret-scan-exceptions.schema.json`. Both files are owned by
`@leojay-net` in `CODEOWNERS`, so changes require maintainer review.

An exception must contain:

- `id`: unique identifier
- `ruleId`: scanner rule id, or `*` with a narrow path
- `path`: repository-relative path or glob, without absolute paths or `..`
- `fingerprint`: `sha256:<digest>` from the scan report, or `*` only for a
  directory of known synthetic fixtures
- `owner`: a handle listed in `allowedOwners`
- `approvedAt`: approval date in `YYYY-MM-DD` format
- `expiresAt`: expiry date in `YYYY-MM-DD` format
- `justification`: at least 15 characters explaining why the match is safe

Rules enforced by the scanner:

- `approvedAt` cannot be in the future.
- `expiresAt` must be after `approvedAt`.
- `expiresAt - approvedAt` cannot exceed `maxExpiryDays` (90 days by default,
  maximum 365).
- Expired or unauthorized exceptions fail the scan even when they would not
  match the current findings.
- Fields that could hold plaintext values (`secret`, `secretValue`,
  `plaintext`, `rawValue`, token/password value fields) are rejected.
- Duplicate exception ids and malformed dates are rejected.

Renew an exception before its expiry by updating `expiresAt` in a reviewed PR.
Remove exceptions that are no longer needed.

## Local use

```sh
make secret-scan-test
make secret-scan
make secret-scan-staged
python3 tools/secret_scanner.py --commits origin/main..HEAD --json
python3 tools/secret_scanner.py --artifacts release-artifacts --json
```

`--json` is safe to attach to CI logs because it contains no detected values.
`--current-date YYYY-MM-DD` makes expiry checks deterministic in tests.

## Leak response

If a scan reports a genuine credential:

1. **Contain** — treat the credential as compromised and revoke it at the
   provider or secret store immediately. Do not rely on rewriting history.
2. **Rotate** — issue a least-privilege replacement and update the repository
   or deployment secret store.
3. **Verify** — confirm the old credential is inactive and review provider logs
   for use during the exposure window.
4. **Document** — record the incident, exposure window, and remediation in the
   security tracker. Never paste the value into an issue or PR.
5. **Recover** — if the match was a verified false positive, add an
   owner-approved, fingerprint-based exception with an expiry date.

## Emergency rotation and provider revocation

For suspected compromise, skip the normal overlap window:

1. Revoke the exposed credential at the provider immediately (dashboard or
   provider API) and confirm it is inactive.
2. Issue a replacement with least privilege and update the deployment secret
   store for every affected environment.
3. Restart or redeploy so startup validation confirms the new credential is
   present and unambiguous.
4. Review provider audit logs for use during the exposure window and record
   the incident in the security tracker without secret material.
5. If a webhook signing key was exposed, rotate it and temporarily accept both
   keys only for the minimum time needed to drain in-flight deliveries.

See `SECURITY.md` for the security-policy summary and reporting contacts, and
`docs/PROVIDER_CREDENTIAL_ROTATION.md` for per-provider rotation procedures.
