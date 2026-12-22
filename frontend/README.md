# Dellivery NDR rescue pilot

AI agent that contacts COD customers after a failed delivery (NDR) on a WhatsApp-style chat, in their language, fixes the delivery (new slot, corrected address, prepaid switch), writes the outcome back to the TMS, and gives the NDR desk a live console with human takeover.

## Core decisions

- **Deploy target:** one long-running Node process (Railway/Render/Fly). Run `next start` plus a worker loop started from `instrumentation.ts` for TMS polling, reminder scheduling, write retries, and SSE. Serverless is a poor fit for the poller/scheduler.
- **Database:** Postgres 16 via `pg` (no ORM). `lib/db.ts` owns the pool and an idempotent `CREATE TABLE IF NOT EXISTS` migration, run lazily on first query. Tables: `ndr_events`, `shipments`, `conversations`, `messages`, `events` (timeline), `write_ops` (idempotency), `optouts`, `jobs`.
- **LLM:** OpenAI-compatible adapter behind `lib/llm/` with a deterministic mock default (`MOCK_LLM=1`) and Superlinked SIE Serverless as the first real provider (`LLM_PROVIDER=sie`, base URL `https://api.superlinked.com/v1`, model `Qwen/Qwen3.5-4B`). Business rules (date/slot, pincode, confirmation, no-promise policy) stay in deterministic server code, never in the model.
- **TMS integration:** per-key rate limiting (~28 req/min), retries with backoff on 5xx/network, pagination via `next_page`, and idempotent writes using a persisted `Idempotency-Key` derived from `(awb, action, canonical payload)`. Verified against the sandbox:
  - Repeating the same key + payload is deduped (one timeline event). Reusing a key with a different payload returns the first result, so a new outcome needs a new key.
  - `GET /v1/pincodes/{pincode}` must be `valid && serviceable`.
  - Re-attempt dates are today..+3 days IST, no Sundays, slots `morning|afternoon|evening`; violations return `422` with `error.code` (`BAD_DATE`, `BAD_SLOT`, `BAD_PINCODE`).
- **Safety:** PII masked before any LLM call and in logs/timelines. STOP opts the customer out and suppresses future contact. No refunds, discounts, or free-delivery promises.
- **Eval hooks:** exact paths, gated behind `EVAL_ENABLED`:
  - `POST /api/eval/conversations` with `{awb, tms_api_key}`
  - `POST /api/eval/conversations/{id}/messages` with `{text}` (responds after any TMS write-back finishes)

## Layout

```
frontend/
  app/api/eval/conversations/route.ts            # POST create conversation (EVAL_ENABLED)
  app/api/eval/conversations/[id]/messages/route.ts  # POST customer message
  app/api/chat/[token]/route.ts                  # GET conversation + messages
  app/api/chat/[token]/messages/route.ts         # POST customer message
  app/(chat)/c/[token]/page.tsx                  # customer chat UI (planned)
  app/ops/                                       # ops console (planned)
  app/api/ops/...                                # takeover, list, metrics (planned)
  app/api/tms/webhook/route.ts                   # webhook ingest (planned)
  lib/api.ts                                     # JSON error/body helpers
  lib/db.ts                                      # Postgres schema + queries
  lib/llm/                                       # provider adapter (mock + OpenAI-compatible/SIE)
  lib/tms/                                       # client, types, errors, rate limit, write store
  lib/agent/engine.ts                            # state machine
  lib/agent/nlu.ts                               # LLM classify/extract + deterministic parsers
  lib/agent/policy.ts                            # STOP, abuse, no-promise, pincode/date rules
  lib/agent/replies.ts                           # templates in en/hi/hinglish/ta
  lib/agent/pii.ts                               # PII masking/redaction
  lib/agent/service.ts                           # persistence + persistence/API bridge
  lib/worker.ts                                  # poller + reminders + retries (planned)
  tests/                                         # tms-client, agent-policy, agent-engine, agent-service
```

## Environment variables

```
TMS_BASE_URL=https://d2fx6o52qv8n2b.cloudfront.net
TMS_SANDBOX_KEY=...            # sandbox tenant key (local dev)
TMS_SANDBOX_TENANT_ID=...

LLM_PROVIDER=sie              # mock | sie | openai
MOCK_LLM=0
LLM_BASE_URL=https://api.superlinked.com/v1
LLM_API_KEY=                   # SIE_API_KEY (or OpenAI-compatible key)
LLM_MODEL=Qwen/Qwen3.5-4B
LLM_TIMEOUT_MS=                # optional; SIE defaults to 600000 for cold starts
LLM_MAX_RETRIES=               # optional; SIE defaults to 10

DATABASE_URL=postgresql://user:pass@localhost:5432/mydatabase
EVAL_ENABLED=true
APP_BASE_URL=https://...
REMINDER_DELAY_MS=...
```

## Run

```bash
npm install --include=dev   # NODE_ENV=production makes npm skip devDependencies
npm run dev
npm test                    # fake-TMS test suite
```
