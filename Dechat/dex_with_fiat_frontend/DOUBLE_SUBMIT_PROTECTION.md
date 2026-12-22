# Double-Submit Protection & Resilient Stellar Transport

This document describes how the frontend prevents duplicate Stellar submissions and
how the resilient RPC/Horizon transport layer behaves under failure.

## Transport abstraction

Stellar reads and submissions go through a single transport abstraction that is
configured with an explicit **primary** and optional **fallback** endpoint for
both RPC and Horizon. Failover is explicit: the transport never silently switches
networks or accounts. Each endpoint is bound to a network passphrase, and
configuration validation rejects missing or mismatched passphrases before any
request is issued.

## Failure classification

Responses and errors are classified separately so callers can react correctly:

- **timeout** — the request exceeded its deadline.
- **retryable transport** — connection reset, 5xx, or transient network errors.
- **not-found** — the resource does not exist (never retried).
- **finality** — the transaction reached a terminal on-chain state.

Read fallback never weakens the expected finality requirement: a fallback
endpoint must satisfy the same finality threshold as the primary.

## Health scoring and cooldown

Each endpoint carries a health score that degrades on failures and recovers on
success. A failing endpoint enters a cooldown window and is skipped until the
cooldown expires, after which it is probed automatically. When all endpoints are
unhealthy the circuit opens and fails clearly rather than hanging, then recovers
automatically once an endpoint passes a probe.

## Idempotent submission

Submission retries must never duplicate a submit operation. Before sending, the
transport derives a stable operation identity (a deterministic idempotency key
from the signed transaction hash and account). Retries reuse that identity, so a
replayed submission returns the same operation identity instead of creating a
second transaction. Only retryable transport and timeout failures are retried;
finality and not-found outcomes are returned as-is.

## Correlation IDs and diagnostics

Every request carries a correlation ID that is preserved across retries and
failover. Diagnostics are privacy-safe: they log endpoint health, classification,
and correlation ID, but never log secrets, signed payloads, or account keys.
