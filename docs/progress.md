# Dellivery NDR Rescue — Build Progress

Status of the forward-deployed engineering build. Covers what has been implemented, how to run it, verified integration behavior, and what remains.

## 1. Problem and target outcomes

Dellivery ships COD parcels for ~2,000 D2C brands. About 18% of first-attempt COD deliveries fail (NDR: non-delivery report). The manual 40-person NDR desk reaches ~35% of customers and often too late. Every RTO costs the brand ₹150–200.

Pilot goals (4 weeks):
- Reach every NDR customer within 30 minutes via chat, in their language.
- Resolve the failure: new delivery slot, corrected address, switch to prepaid, or confirmed RTO.
- Write the outcome back to the TMS without double-booking.
- Give the NDR desk visibility, human takeover, and rescue metrics.
- Keep cost below ₹10 per rescued shipment.
- Customer stops (`STOP`) are honoured permanently. No refunds, discounts, or free-delivery promises. No customer PII sent to third-party AI.

## 2. Setup

Prerequisites:
- Node.js 22+ (tested on 24.13.0)
- PostgreSQL 16 (any 13+ for `gen_random_uuid()`); local database `mydatabase`
- A TMS sandbox tenant: `curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants -H "Content-Type: application/json" -d '{"name":"your-team"}'` → copy `tenant_id` and `api_key`
- Optional: Superlinked SIE API key from `https://console.superlinked.com` (leave `LLM_API_KEY` empty to run in deterministic mock mode)

Steps:
1. `cd frontend`
2. `cp .env.example .env.local` and fill in the values.
3. Ensure the database exists, e.g. `CREATE DATABASE mydatabase;`.
4. `npm install --include=dev` — required because this shell has `NODE_ENV=production`, which otherwise omits devDependencies.
5. `npx tsc --noEmit`
6. `npm test` — 43 tests using the fake TMS and mock LLM; no external calls.
7. `npm run dev` → `http://localhost:3000`

Schema migration runs automatically on the first DB query (`lib/db.ts`); there is no separate migration command.

### .env.example

Committed at `frontend/.env.example` (secrets stay in `frontend/.env.local`, which is gitignored):

```dotenv
# Dellivery TMS sandbox
TMS_BASE_URL=https://d2fx6o52qv8n2b.cloudfront.net
TMS_SANDBOX_KEY=
TMS_SANDBOX_TENANT_ID=

# LLM (OpenAI-compatible; Superlinked SIE Serverless defaults shown)
LLM_PROVIDER=sie
MOCK_LLM=0
LLM_BASE_URL=https://api.superlinked.com/v1
LLM_API_KEY=
LLM_MODEL=Qwen/Qwen3.5-4B
# LLM_TIMEOUT_MS=600000
# LLM_MAX_RETRIES=10

# Postgres
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/mydatabase

# App / eval
EVAL_ENABLED=true
APP_BASE_URL=http://localhost:3000
REMINDER_DELAY_MS=600000
```

| Variable | Purpose |
| --- | --- |
| `TMS_BASE_URL` | TMS sandbox base URL. |
| `TMS_SANDBOX_KEY`, `TMS_SANDBOX_TENANT_ID` | Local sandbox tenant credentials for polling/dev. Eval requests pass their own `tms_api_key`. |
| `LLM_PROVIDER`, `MOCK_LLM`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | Provider selection and credentials. `MOCK_LLM=1` forces the deterministic mock. |
| `LLM_TIMEOUT_MS`, `LLM_MAX_RETRIES` | Optional overrides (SIE defaults: 600000 ms, 10 retries for cold starts). |
| `DATABASE_URL` | Postgres connection string. |
| `EVAL_ENABLED` | Enables the `/api/eval/*` test hooks once implemented. |
| `APP_BASE_URL` | Public base URL used for chat links. |
| `REMINDER_DELAY_MS` | Delay before the single reminder is sent. |

## 3. Test logins and credentials

No app-level authentication exists yet. Keep `/ops` local or behind a private network until the ops login is built. Secrets live only in `frontend/.env.local` (gitignored) and are never committed, logged, or sent to the LLM.

| System | Where used | Test access |
| --- | --- | --- |
| Local Postgres | `DATABASE_URL` | Local dev instance, database `mydatabase`; credentials are the local Postgres credentials in `.env.local`. Dev only. |
| Dellivery TMS sandbox | TMS client, poller, eval hooks | Tenant created via `POST /v1/sandbox/tenants`: `tenant_id=tab347b81`; its `api_key` is in `frontend/.env.local` as `TMS_SANDBOX_KEY` (not committed). Eval hooks receive `tms_api_key` per request. |
| Superlinked SIE Serverless | NLU calls (`lib/agent/nlu.ts`) | Key in `frontend/.env.local` as `LLM_API_KEY`; base URL `https://api.superlinked.com/v1`; model `Qwen/Qwen3.5-4B`. Rotate the key in the Superlinked console if it was shared in chat. |
| Ops console (`/ops`) | Planned (M5) | No auth yet. Add a shared demo login (or restrict access) before any public deployment. |

## 4. Feature status

| Scope | Feature | Status | Notes |
| --- | --- | --- | --- |
| M1 | Discovery note (`docs/discovery.md`) | Not started | Brief and transcript reviewed; source material mapped in this doc. |
| M2 | TMS client: retries/backoff, rate limit, pagination, idempotent write-back | Done | `lib/tms/*`; 14 tests covering lost-response reconciliation, 429/5xx, 422 codes. |
| M2 | TMS poller/webhook ingest + worker loop | Planned | Polling contract verified; worker not built. |
| M3 | Conversation engine: reason-specific starts, 4 languages, structured outcomes, address/pincode/landmark, prepaid, confirmation | Done | `lib/agent/*`; deterministic + SIE NLU; 29 agent tests. |
| M3 | Single reminder, then hand to ops | Partial | `engine.remind()` tested; service inserts the reminder job (cancelled on reply); worker execution pending. |
| M3 | Polite close on refusal/abuse; STOP handling | Done | Engine + tests; opt-out write via TMS client. |
| M3 | Persistence + the two eval hooks | Done | `lib/agent/service.ts` + `/api/eval/conversations` and `/api/eval/conversations/[id]/messages`; verified end-to-end against the sandbox. |
| M4 | TMS write-back (`reattempt`, `address`, `prepaid`, `rto`, `opt-out`) | Done | Wrappers + idempotency + reconciliation in `TmsClient`; wired in engine. |
| M4 | Per-shipment timeline events | Done | Masked events persisted to `events` on every engine transition; `messages` persisted with masked copy; reminder job scheduled/cancelled. |
| M5 | Ops console (filters, conversation view, takeover, metrics) | Planned | Chat API (`/api/chat/[token]`) and takeover-aware service (`mode=human`) ready; UI not built. |
| M6 | PII masking in prompts/logs; no-promise policy; STOP opt-out | Done (core) | Masking helpers + engine wiring + tests; final persistence/log sweep pending. |
| G1 | Eval harness on 300 sample conversations + ₹/rescue | Planned | Dataset analyzed; engine ready to replay. |
| G2 | Per-brand config (tone, allowed actions, languages) | Planned | Not started. |
| Bonus | Pincode serviceability check | Done | `TmsClient.checkPincode` + `policy.validatePincode` + engine. |
| Bonus | Replies in Hindi/Tamil script | Done | Templates and NLU cover `hi`, `ta`, `hinglish`, `en`. |
| Bonus | Outbound voice call fallback | Not started | — |
| Core | Chat API (`GET /api/chat/[token]`, `POST /api/chat/[token]/messages`) | Done | Same persistence/engine path as eval hooks; returns state + replies. |
| Core | Web chat UI `/c/[token]` | Planned | — |
| Core | Postgres schema/migration | Done | 8 tables live in local Postgres. |
| Core | LLM adapter (mock + SIE) | Done | Structured output verified against SIE. |
| Docs | Progress doc, decisions README, `.env.example` | Done | `docs/progress.md`, `frontend/README.md`, `frontend/.env.example`. |

## 5. Core technical decisions

| Area | Decision |
| --- | --- |
| Deploy target | One long-running Node service (Railway/Render/Fly). `next start` plus a worker loop from `instrumentation.ts` for TMS polling, reminders, retries, and SSE. Serverless cannot host the poller/scheduler well. |
| Database | Postgres 16 via `pg`, no ORM. Schema auto-migrates lazily (`CREATE TABLE IF NOT EXISTS`) on first query. |
| LLM | OpenAI-compatible provider adapter. Deterministic mock default (`MOCK_LLM=1`). Superlinked SIE Serverless is the configured provider (`https://api.superlinked.com/v1`, model `Qwen/Qwen3.5-4B`). |
| Business logic | Deterministic server-side state machine. LLM is an NLU/reply helper only; it never decides dates, pincodes, confirmations, or policy. |
| TMS integration | Per-key token bucket (~28 req/min), automatic retry with backoff/`Retry-After`, pagination, idempotent writes with persisted keys and timeline reconciliation. |
| Chat | WhatsApp-style web chat at `/c/[token]`; same engine serves the eval hooks and real chat. |
| Safety | PII masked before LLM calls and in timeline event payloads. STOP suppression, abuse close, no-promise enforcement, pincode/serviceability validation. |

## 6. Verified TMS sandbox behavior

Probed with a live sandbox tenant (`POST /v1/sandbox/tenants` gives `tenant_id`, `api_key`, and 2,000 seeded NDR events). AWBs and NDR IDs are tenant-prefixed (e.g. `DLVAB34100000`, `NDRAB3400001`).

### Read shapes

- `GET /v1/ndr?status=open&page=1&per_page=50` returns:
  ```json
  { "data": [ /* NDR events */ ], "page": 1, "per_page": 50, "total": 2000, "next_page": 2 }
  ```
  `next_page` is `null` on the final page.
- `GET /v1/ndr?awb=<awb>` returns the same envelope with a one-element `data` array and `status: "open"`.
- `GET /v1/shipments/<awb>` returns:
  ```json
  {
    "awb": "...",
    "brand": "Plum",
    "status": "NDR",
    "payment_mode": "COD",
    "cod_amount": 749,
    "address": { "line1": "...", "city": "...", "pincode": "..." },
    "next_attempt": null,
    "opted_out": false,
    "timeline": [
      { "at": "...", "event": "DELIVERY_FAILED", "detail": "CUSTOMER_NOT_REACHABLE" }
    ]
  }
  ```
- `GET /v1/pincodes/<pincode>` returns `{ "pincode", "valid", "serviceable" }`. Check both flags: `000000` and `999999` are `valid: true` but `serviceable: false`; `41102` is `valid: false`.

### Write behavior

- Writes accept `Idempotency-Key`. Repeating the same key + payload returns the original `200` response and adds exactly one timeline event.
- Reusing the same key with a **different** payload returns the first stored response and ignores the new payload. A new outcome must use a new key, so keys are derived from `(awb, action, canonical payload)`.
- Validation errors return `422` with `{"error":{"code":"...","message":"..."}}`:
  - `BAD_PINCODE` (non-6-digit or unserviceable)
  - `BAD_DATE` (outside today..+3 days IST, or Sunday)
  - `BAD_SLOT` (not `morning|afternoon|evening`)
- Write response shape is shipment-like: `{awb, status, next_attempt, address, payment_mode, payment_link, opted_out}`.
- Server clock is UTC; the reattempt date window is anchored to IST today. Timeline detail includes the `note`.

### SIE behavior

- `Qwen/Qwen3.5-4B` on SIE Serverless accepts `response_format: {type: "json_schema", json_schema: {name, strict, schema}}` and returns schema-valid JSON.
- Cold models respond `503` with `Retry-After` (observed 60s/40s) before succeeding. The LLM adapter retries with a long timeout and `Retry-After` handling.

## 7. Implemented components

### 7.1 Environment

`frontend/.env.local` (gitignored) is configured with:
- `TMS_BASE_URL`, `TMS_SANDBOX_KEY`, `TMS_SANDBOX_TENANT_ID`
- `LLM_PROVIDER=sie`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, `MOCK_LLM=0`
- `DATABASE_URL` (local Postgres 16, database `mydatabase`)
- `EVAL_ENABLED=true`, `APP_BASE_URL`, `REMINDER_DELAY_MS`

Note: the shell environment has `NODE_ENV=production`, which makes `npm install` skip devDependencies. Use `npm install --include=dev` (or clear `NODE_ENV`).

### 7.2 Database — `frontend/lib/db.ts`

Lazy `pg.Pool` (`getPool()`), migration run once on first `query()`/`initDb()`. Tables:

- `ndr_events` — `ndr_id` PK, `awb`, `brand`, `reason_code`, `attempt_no`, `attempted_at`, raw JSONB, `status`, `created_at`
- `shipments` — `awb` PK, brand, status, payment_mode, cod_amount, recipient name/phone, address lines + `landmark`, city/state/pincode, `next_attempt_date` + `next_attempt_slot`, opted_out, updated_at
- `conversations` — `id` UUID PK, `awb` FK, `tms_api_key`, `reason_code`, `language`, `state`, `context` JSONB, `outcome`, `resolved_at`, `mode` (`bot|human`), `needs_human`, timestamps
- `messages` — `id` BIGSERIAL, `conversation_id` FK, `role` (`customer|agent|human`), `text`, `masked_text`, `created_at`
- `events` — append-only timeline: `awb`, `conversation_id`, `type`, masked `payload` JSONB, `created_at`
- `write_ops` — `idempotency_key` UNIQUE, `awb`, `action`, `payload_hash`, `status` (`pending|done|failed`), `response` JSONB
- `optouts` — reference (awb/customer) PK, reference_type, created_at
- `jobs` — id, type (`reminder|retry`), conversation_id, run_at, status, payload

Migration has been executed against the live local database; all 8 tables exist.

### 7.3 LLM adapter — `frontend/lib/llm/`

- `provider.ts` — `LLMProvider` interface (`complete`, `completeJSON`), `LLMRequest` with optional JSON schema, JSON extraction helper.
- `mock.ts` — deterministic `MockLLMProvider` with pluggable responder (used in tests and `MOCK_LLM=1`).
- `openai.ts` — zero-dependency fetch-based `OpenAICompatibleProvider`: timeout via `AbortController`, retries on 408/409/425/429/5xx/network, honours `Retry-After`, exponential backoff + jitter, sends `response_format: json_schema`.
- `index.ts` — `createLLMProvider(env)`: mock when `MOCK_LLM=1`, `LLM_PROVIDER=mock`, or no key; SIE defaults (`https://api.superlinked.com/v1`, `Qwen/Qwen3.5-4B`, 600s timeout, 10 retries); OpenAI defaults otherwise.

### 7.4 TMS client — `frontend/lib/tms/`

- `types.ts` — NDR event, shipment, pincode, payloads, write-op store contract.
- `errors.ts` — `TmsError`, `TmsValidationError` (with `code`).
- `rate-limit.ts` — `TokenBucketRateLimiter` (default capacity/refill 28/min), `penalize(waitMs)` for 429/Retry-After, shared per-key limiter registry.
- `write-store.ts` — Postgres `write_ops` store (`claim` via `ON CONFLICT DO NOTHING`, `markDone`, `markFailed`).
- `client.ts` — `TmsClient`:
  - `listNdr`, `listAllNdr` (drains `next_page`), `getNdrByAwb`, `getShipment`, `checkPincode`.
  - Write wrappers: `scheduleReattempt`, `updateAddress`, `switchToPrepaid`, `confirmRto`, `optOut`.
  - `writeAction`: canonical JSON → SHA-256 payload hash → deterministic `Idempotency-Key`; claims `write_ops` first; short-circuits `done` records; rethrows cached failures; retries with the same key; treats `409` as success and reconciles from shipment; on exhausted retries/network errors reconciles via shipment state (date/slot, address, prepaid, RTO, opt-out); caches `422` validation errors as `failed`.
  - `422` surfaces typed `TmsValidationError` (no retry).

### 7.5 Agent policy and safety — `frontend/lib/agent/`

- `policy.ts`
  - IST date strings, add-days/day-of-week helpers.
  - `validateReattemptDate` / `validateReattempt`: today..+3 IST, no Sunday, slots `morning|afternoon|evening`, returns `BAD_DATE` / `BAD_SLOT`.
  - `parseRelativeDay` / `parseSlot` in English, Hinglish, Hindi, Tamil.
  - `detectLanguage`: script detection (Tamil/Devanagari) + romanized Hinglish heuristics.
  - `isStop` (explicit STOP/opt-out phrases; deliberately does not match "stop wasting my time"), `isAbusive`, `isOffTopic`, `asksForPromise`, `hasForbiddenPromise` (negation-aware), `isPincodeFormat`, `validatePincode` (`valid && serviceable`).
- `pii.ts`
  - Tokens `<NAME>`, `<PHONE>`, `<ADDRESS>`, `<PINCODE>`, `<EMAIL>`.
  - `maskText` masks known context fields plus generic Indian phone/email patterns and labelled pincodes; `unmaskText` restores known tokens; `redactForLogs` recursively redacts sensitive keys and phone numbers.
- `replies.ts`
  - Templates in `en`, `hinglish`, `hi`, `ta` for every reason greeting, reminder, STOP confirmation, no-promise refusal, abuse close, off-topic redirect, date/slot prompts and errors, pincode prompts/errors, address confirmation/success, reattempt confirmation/success, prepaid prompt/success, RTO confirmation/success, generic failure. Localized slot labels and variable interpolation.
- `nlu.ts`
  - Deterministic extraction: pincode (keyword forms across English/Hinglish/Hindi/Tamil plus standalone 5–6 digit fallback), landmark patterns, line-1 address extraction, denial detection, affirmation detection, prepaid intent.
  - `classifyDeterministic` with safety-first intent ordering (stop → promise → abuse → off-topic → deny → prepaid → address → delivery → confirm → other).
  - `classifyWithLlm` with JSON schema (`NLU_JSON_SCHEMA`), sanitized output.
  - `analyzeMessage`: deterministic + LLM merge — deterministic extracted fields win, LLM fills missing fields and classifies ambiguous intent; safety intents from either side take priority.

### 7.6 Conversation engine — `frontend/lib/agent/engine.ts`

`ConversationEngine` takes `{ tms, llm?, now?, events? }` and is storage-agnostic: callers persist the returned snapshot/messages/events.

- `startConversation({awb, brand, reasonCode, city, preferredLanguage})` → initial snapshot (`collecting`), language from preferred value or `en`, reason-specific greeting.
- `handleMessage(snapshot, text, customerPii)`:
  - Terminal states (`done`, `closed`, `opted_out`, `needs_human`) return no replies, so opt-outs never get messaged again.
  - Language updates from detected input (non-English language is never downgraded to English on short replies).
  - Masks PII in both the LLM prompt and emitted timeline `message.out` events (customer context + newly supplied address fields).
  - Policy branches: STOP → `optOut` write, `opted_out`, one confirmation; promise request → no-promise reply, no write; abuse → `closed` + `close_politely`, no write; off-topic → redirect, keep going.
  - Collecting phase:
    - Address: merges line1/landmark/pincode across turns, checks pincode serviceability, rejects invalid/unserviceable (keeps line1/landmark), asks again, then summarizes and waits for confirmation.
    - Delivery: resolves relative day to IST date, validates today..+3/no Sunday/slot, asks for missing pieces, re-prompts on invalid, summarizes and waits for confirmation.
    - Denial / prepaid: moves to `confirming` with the matching confirm prompt.
  - Confirming phase: accepts corrections that change the pending data; on explicit confirmation performs the TMS write; on `TmsValidationError` returns to collecting (e.g. clear pincode); on unexpected write failure sets `needs_human` and sends the generic error; on success sets `done` + outcome (`reattempt`, `address_update`, `prepaid`, `rto`) and sends the localized success message.
  - Emits timeline events: `conversation.started`, `message.in`, `message.out` (masked), `policy.*`, `intent.*`, `pincode.checked`, `pincode.rejected`, `validation.failed`, `tms.write.started|succeeded|failed`, `outcome.set`, `reminder.sent`.
- `remind(snapshot)` → one reminder message, sets `reminderSent` and `needsHuman` flag; returns `null` on repeat or terminal conversations. Chat can still accept a reply after the reminder.

### 7.7 State model stored in `conversations`

- `state`: `collecting | confirming | done | closed | opted_out | needs_human`
- `context JSONB`: `{ collected: {date?, slot?, line1?, landmark?, pincode?, city?}, pending?: "reattempt|address|prepaid|rto", lastAsked?, reminderSent?, lastPolicy? }`
- `outcome`: `reattempt | address_update | prepaid | rto | opt_out | close_politely` once resolved; `null` otherwise.
- `language`, `needs_human`, `mode` (`bot|human`), `tms_api_key` (per conversation, from eval requests or tenant config).

### 7.8 Persistence service and API routes

`lib/agent/service.ts` is the bridge between the engine and Postgres/TMS:

- `startConversationForAwb({awb, tmsApiKey}, deps?)`
  - Builds a `TmsClient` for the request key, reads the NDR with `getNdrByAwb`, upserts `shipments` and `ndr_events`.
  - Respects local `optouts`: an opted-out AWB produces an `opted_out` conversation with no greeting (and no further contact).
  - Runs `engine.startConversation`, inserts the `conversations` row, stores the greeting in `messages`, persists masked timeline events in `events`, and enqueues a `jobs` reminder at `now + REMINDER_DELAY_MS`.
- `handleCustomerMessage({conversationId, text}, deps?)`
  - Loads conversation + shipment PII context; persists the customer message (with masked copy), cancels any pending reminder job.
  - If `mode = 'human'`, stores the message and stops auto-replies (takeover support).
  - Runs `engine.handleMessage` with the stored snapshot, persists all reply messages, updates `conversations` (`language`, `state`, `context`, `outcome`, `needs_human`, `resolved_at`), stores masked events, and mirrors the outcome onto `shipments` (address/next attempt/payment mode/RTO/opted_out) plus `optouts` when needed.
- `getConversationView(id)` returns the conversation and ordered messages for the chat/ops views.
- Dependency injection (`tmsFactory`, `llm`, `now`) allows integration tests with a fake TMS and mock LLM.

Routes (Next.js 16 route handlers, `params` awaited as a Promise):

- `app/api/eval/conversations/route.ts` — `POST {awb, tms_api_key}` → `{conversation_id, messages: [{text}]}`; gated by `EVAL_ENABLED === "true"`.
- `app/api/eval/conversations/[id]/messages/route.ts` — `POST {text}` → `{messages: [{text}]}` after synchronous processing including TMS write-back; gated by `EVAL_ENABLED`.
- `app/api/chat/[token]/route.ts` — `GET` conversation + messages.
- `app/api/chat/[token]/messages/route.ts` — `POST {text}` → `{messages, state, outcome}`.
- `lib/api.ts` — JSON error helpers and body parsing; errors mapped from `ServiceError` (`404 NDR_NOT_FOUND`, `404 CONVERSATION_NOT_FOUND`, etc.).

Verified end-to-end against the live sandbox with a fresh `ADDRESS_ISSUE` NDR: create conversation returned the greeting; address message returned the confirmation summary; `"Yes, correct"` returned the success message and the TMS shipment timeline gained `ADDRESS_UPDATED` with the corrected line1/landmark/pincode.

## 8. Test suite

Runner: Node built-in test runner with `tsx`. Command in `frontend/package.json`: `npm test`.

Current result: **47 tests pass, 0 fail; `npx tsc --noEmit` clean.** The service integration tests require `DATABASE_URL` (loaded from `.env.local` via `--env-file-if-exists=.env.local`) and are skipped automatically when it is absent.

| File | Tests | Covers |
| --- | --- | --- |
| `tests/tms-client.test.ts` | 14 | Fake TMS HTTP server: 5xx retry, 429 `Retry-After` + limiter penalty, pagination drain, read shapes, canonical idempotency keys, duplicate write → one timeline event, lost write response (same key retry + reconcile), exhausted retries reconcile, 409 success, invalid pincode `BAD_PINCODE`, out-of-range/Sunday date `BAD_DATE`, bad slot `BAD_SLOT`, token bucket behavior. |
| `tests/agent-policy.test.ts` | 12 | IST date window/boundary/Sunday, `BAD_DATE`/`BAD_SLOT`, relative day/slot parsing in 4 languages, language detection, STOP/abuse/off-topic/promise detection, forbidden promise negation, pincode format/serviceability, PII masking/unmasking/log redaction, reply template coverage. |
| `tests/agent-engine.test.ts` | 17 | Reason-specific greetings + preferred language, address flow incl. masked events and PII-free prompts, bad-pincode rejection + correction flow, unserviceable pincode, reattempt flow, SIE NLU merge + masked prompt, LLM off-topic, Tamil flow, RTO, prepaid, STOP silence, abuse close, multilingual abuse/off-topic, no-promise, reminder once + reply after reminder, validation error recovery, unexpected write failure handoff. |
| `tests/agent-service.test.ts` | 4 | Real Postgres + fake TMS + mock LLM: address flow persists conversation/messages/events, masks event payloads, cancels reminder job, mirrors outcome to shipments, sets `resolved_at`; STOP inserts optout, sets `shipments.opted_out`, and suppresses restarts; `mode=human` leaves replies to ops; missing NDR/conversation return typed 404s. |

## 9. AI usage log

### Product LLM usage (development so far)

Provider: Superlinked SIE Serverless, model `Qwen/Qwen3.5-4B` (`LLM_PROVIDER=sie`, base URL `https://api.superlinked.com/v1`). All automated tests use `MockLLMProvider`; `npm test` makes no live SIE calls.

| Date (IST) | Purpose | Prompt tokens | Completion tokens | Total tokens | Credits | Outcome |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| 2026-12-22 | Connectivity smoke test ("Say hello in five words.") | 18 | 10 | 28 | 3 | 200 OK in 1.7s |
| 2026-12-22 | Structured `json_schema` NLU probe (reschedule sentence) | 230 | 30 | 260 | 12 | 200 OK after two cold-start `503`s (`Retry-After` 60s, 40s) |

Not yet measured: runtime tokens/credits per conversation and ₹ cost per rescued shipment. This will be captured by the G1 eval harness and the ops metrics.

### AI-assisted development log

| Date (IST) | Tool | Activity |
| --- | --- | --- |
| 2026-12-22 | Command Code coding assistant | Reviewed the client brief, kick-off transcript, 2,000 NDR events and 300 sample conversations; extracted reason/action distributions. |
| 2026-12-22 | Command Code coding assistant | Created and probed a TMS sandbox tenant; verified read shapes, write responses, idempotency, pincode/date/slot validation errors and lost-response behavior. |
| 2026-12-22 | Command Code coding assistant | Built LLM provider adapter (mock + OpenAI-compatible/SIE), Postgres schema, TMS client + fake-TMS suite, policy/PII/reply templates, NLU and conversation engine + tests. |
| 2026-12-22 | Command Code coding assistant | Produced decisions README, `.env.example` and this progress document. |

Data handling: customer names, phone numbers, addresses and pincodes are masked before any LLM call in the engine; development probes sent only synthetic text. No customer PII from the pack was sent to SIE.

## 10. Repository layout (current)

```
redeliver/
  dellivery_pack/                    # supplied brief, transcript, datasets, TMS docs
  docs/
    progress.md                      # this file
  frontend/
    .env.local                       # local secrets (gitignored)
    .env.example                     # committed placeholder env reference
    README.md                        # core decisions + env var reference
    lib/
      db.ts                          # Postgres pool + lazy migration
      api.ts                         # JSON error/body helpers for route handlers
      llm/                           # provider adapter (mock + OpenAI-compatible/SIE)
      tms/                           # TMS client, types, errors, rate limit, write store
      agent/                         # policy, pii, replies, nlu, engine, service
    tests/                           # tms-client, agent-policy, agent-engine, agent-service
    app/
      api/eval/conversations/route.ts
      api/eval/conversations/[id]/messages/route.ts
      api/chat/[token]/route.ts
      api/chat/[token]/messages/route.ts
      page.tsx                       # default page (chat/ops UI still to build)
```

## 11. Eval contract (implemented)

Exact endpoints required by automated tests, gated behind `EVAL_ENABLED === "true"`:

- `POST /api/eval/conversations` with `{"awb", "tms_api_key"}`
  - Reads the NDR from the TMS sandbox using that key, creates the conversation, returns `{"conversation_id", "messages": [{"text"}]}`.
- `POST /api/eval/conversations/{id}/messages` with `{"text"}`
  - Delivers one customer message, processes it synchronously including any TMS write-back, returns the agent replies `{"messages": [{"text"}]}`.

Both are implemented in `app/api/eval/...` and verified against the sandbox; the TMS client already retries/reconciles lost write responses.

## 12. Remaining work

1. **Eval harness (G1)** — replay the 300 sample conversations on a fake TMS, compare outcome/gold fields and policy expectations, report accuracy by action/language and ₹ cost per rescued shipment.
2. **Worker** — TMS NDR poller + webhook ingest, reminder job execution, retry reconciliation, opts-out suppression checks from TMS shipment state.
3. **Web chat UI** — WhatsApp-style thread at `/c/[token]` calling the chat API.
4. **Ops console (M5)** — live list with filters, conversation view, human takeover toggle (`mode = human`) + ops reply API, metrics (contacted, resolved, rescued %, median time to resolve, ₹/rescue), SSE.
5. **Safety/compliance completion** — final log/error-reporting PII sweep, verify event/message masking end-to-end in ops views, opt-out suppression across restarts.
6. **Discovery note (M1)** — `docs/discovery.md` (max 2 pages): users, today's process, metrics, scope/non-scope, risks.
7. **Deploy + docs** — deployment env, README finalization, demo data.
8. **Optional (bonus)** — outbound voice fallback, pincode serviceability already covered, Hindi/Tamil script replies already implemented.

## 13. Useful commands

```bash
cd frontend
npm install --include=dev
npx tsc --noEmit
npm test
npm run dev
```
