# Performance Budgets (Admin Audit + Chat History)

Issue #275 enforces bounded render time, request count, and memory use for representative large datasets.

## Budgets

Defined in `src/lib/performanceBudgets.ts`:

- **Audit table**
  - Page size: 20 rows rendered/requested.
  - Export: max 50 requests/pages, max 10,000 rows, paginated by `limit=20`.
  - Representative dataset: 10,000 rows.
- **Payout audit API/export**
  - API page limit: 100.
  - CSV export: bounded by `maxRows` (default 10,000, hard cap 10,000), paginated internally.
- **Chat history**
  - Default page: 20 messages.
  - Visible render window cap: 200 messages (`MAX_VISIBLE_MESSAGES`) to bound DOM/memory.
  - Session pagination: capped visible window (default 200).
  - Representative history: 5,000 messages; slice/render budget asserted in tests.

## Enforcement points

- `src/hooks/useChatPagination.ts` / `src/lib/chatPaginationUtils.ts` - caps visible message window.
- `src/hooks/useSessionPagination.ts` - caps visible session window.
- `src/components/AuditTable.tsx` - paginated bounded export (no 10k single request).
- `src/app/admin/page.tsx` - bounded admin audit CSV export requests/rows.
- `src/lib/payout/auditLedger.ts` / `src/app/api/admin/payout-audit/route.ts` - bounded CSV export.

## Tests

- `src/lib/performanceBudgets.test.ts` - budget evaluation, representative chat slice, bounded export request counts.
- Existing pagination/audit tests cover normal paths; failures/boundaries covered by budget tests.

## Operational notes

- Exports are intentionally bounded; for larger datasets, use filtered exports or backend streaming/job export (future work).
- No credentials or real user data in fixtures; synthetic fixtures remain subject to `pnpm test:fixtures:privacy`.

## Cross-service capacity limits (Issue #534)

This section defines the single capacity model for critical service boundaries so slow dependencies or burst traffic degrade predictably instead of exhausting queues or producing misleading outcomes.

### Traffic profiles and concurrency limits

| Boundary | Profile | Concurrency limit | Notes |
| --- | --- | --- | --- |
| Chat API routes | Burst + sustained | 50 concurrent requests / instance | Per-user cap 5 in-flight; excess returns `429` with `Retry-After`. |
| SSE connections | Long-lived | 500 concurrent streams / instance | Per-user cap 3 streams; oldest stream closed on overflow. |
| Event projection / ingestion | Sustained + catch-up | 100 events/sec sustained, 500 events/sec burst | Bounded in-memory queue (see below); backpressure pauses ingestion. |
| Payout APIs | Burst | 20 concurrent requests / instance | Idempotency keys required; excess queued up to budget then `503`. |
| Provider sandbox calls | Burst | 10 concurrent calls / provider | Per-provider circuit breaker; excess fails fast. |
| Contract interactions | Sustained | 5 concurrent tx submissions / wallet | Nonce-serialized; excess queued with bounded wait. |

### Timeout, queue, retry, and circuit-breaker budgets

| Boundary | Request timeout | Queue bound | Retry policy | Circuit breaker |
| --- | --- | --- | --- | --- |
| Chat API | 10s | 100 pending | 2 retries, exponential backoff (250ms base, jitter), max 2s | Open after 5 failures / 30s; half-open probe after 15s |
| SSE | 30s idle heartbeat | 1,000 buffered events / stream | Reconnect with backoff (1s base, max 30s, jitter) | N/A (client reconnect) |
| Event projection | 5s per batch | 10,000 events in memory (hard cap) | 3 retries, backoff 500ms base, max 5s | Pause ingestion after 10 consecutive batch failures |
| Payout API | 15s | 50 pending | No automatic retry on non-idempotent; 1 retry on idempotent | Open after 5 failures / 30s |
| Provider calls | 8s | 20 pending | 2 retries, backoff 300ms base, max 3s | Open after 5 failures / 60s; half-open after 30s |
| Contract interactions | 60s confirmation | 10 pending tx | 1 retry on transient RPC error only | Open after 3 RPC failures / 30s |

All retries use jittered exponential backoff and a hard retry cap to prevent retry storms. Queues are bounded in memory; when full, callers receive explicit backpressure (`429`/`503`) rather than unbounded growth.

### Graceful degradation and backpressure

- **Slow dependency**: timeouts fire within budget; callers receive a typed degraded response and the circuit breaker opens to fail fast.
- **Saturation**: bounded queues reject new work with `429`/`503` and `Retry-After`; SSE streams buffer up to the per-stream cap then drop oldest events and signal a resync.
- **SSE slow clients**: per-stream buffer is bounded; slow consumers are disconnected and must reconnect with `Last-Event-ID` to replay from the bounded replay window.
- **Replay queue**: bounded to 1,000 events per stream; older events require a full resync rather than unbounded retention.
- **Event indexer catch-up**: ingestion pauses when the in-memory queue hits its hard cap, applying backpressure to the source instead of growing memory.

### Load tests and baseline

Load profiles live under `load/` and use k6 (or the repository-standard runner):

- `load/api-routes.js` - burst and sustained profiles for chat and payout API routes.
- `load/sse.js` - SSE connection ramp, slow-client, and reconnect scenarios.
- `load/event-ingestion.js` - sustained ingestion and indexer catch-up.
- `load/provider-sandbox.js` - provider burst and slow-dependency fault injection.

Each profile asserts the budgets above (latency, error rate, queue depth, memory) and records a repeatable baseline. Dependency fault and saturation scenarios are included so slow or unavailable dependencies are verified to degrade predictably.

### Operator indicators

- In-flight request count and queue depth per boundary.
- `429`/`503` backpressure rate and `Retry-After` emissions.
- Circuit-breaker state transitions (open/half-open/closed) per dependency.
- SSE active streams, per-stream buffer depth, and reconnect rate.
- Event ingestion queue depth and pause/resume events.
- Retry counts and retry-storm guard trips.
