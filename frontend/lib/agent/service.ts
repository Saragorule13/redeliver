import { query } from "../db";
import { createLLMProvider, type LLMProvider } from "../llm";
import { TmsClient } from "../tms/client";
import type { NdrEvent } from "../tms/types";
import {
  ConversationEngine,
  type AgentContext,
  type ConversationPhase,
  type ConversationSnapshot,
  type EngineEvent,
  type TmsOps,
} from "./engine";
import { classifyDeterministic } from "./nlu";
import { maskText, redactForLogs, type PiiContext } from "./pii";
import type { SupportedLanguage } from "./policy";

export interface ConversationTms extends TmsOps {
  getNdrByAwb(awb: string): Promise<NdrEvent | null>;
}

export interface ServiceDeps {
  tmsFactory?: (apiKey: string) => ConversationTms;
  llm?: LLMProvider;
  now?: () => Date;
}

export class ServiceError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ServiceError";
    this.status = status;
    this.code = code;
  }
}

export interface StartedConversation {
  conversationId: string;
  messages: string[];
  state: ConversationPhase;
  outcome: string | null;
}

export interface MessageResult {
  conversationId: string;
  messages: string[];
  state: ConversationPhase;
  outcome: string | null;
}

export interface ConversationView {
  conversationId: string;
  awb: string;
  brand: string;
  language: string;
  state: string;
  outcome: string | null;
  mode: string;
  needsHuman: boolean;
  createdAt: string;
  messages: { id: string; role: string; text: string; createdAt: string }[];
}

interface ConversationRow {
  id: string;
  awb: string;
  tms_api_key: string | null;
  reason_code: string;
  language: string;
  state: string;
  context: unknown;
  outcome: string | null;
  mode: string;
  needs_human: boolean;
  brand: string;
  city: string | null;
  address_line1: string | null;
  pincode: string | null;
  phone: string | null;
  recipient_name: string | null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

function normalizeContext(raw: unknown): AgentContext {
  if (!raw || typeof raw !== "object") return { collected: {} };
  const obj = raw as Partial<AgentContext>;
  const collected =
    obj.collected && typeof obj.collected === "object" ? obj.collected : {};
  return { ...obj, collected };
}

function initialLanguage(preferred?: string | null): SupportedLanguage {
  const value = preferred?.trim().toLowerCase();
  if (value === "hi" || value === "hindi") return "hi";
  if (value === "ta" || value === "tamil") return "ta";
  if (value === "hinglish") return "hinglish";
  return "en";
}

function reminderDelayMs(): number {
  const raw = Number(process.env.REMINDER_DELAY_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 600_000;
}

function maskMessage(
  text: string,
  pii: PiiContext,
  collected?: AgentContext["collected"],
): string {
  const basic = classifyDeterministic(text);
  let masked = maskText(text, pii);
  masked = maskText(masked, {
    addressLine1: basic.line1 ?? undefined,
    landmark: basic.landmark ?? undefined,
    pincode: basic.pincode ?? undefined,
  });
  if (collected) {
    masked = maskText(masked, {
      addressLine1: collected.line1,
      landmark: collected.landmark,
      pincode: collected.pincode,
    });
  }
  return masked;
}

function piiFromRow(row: ConversationRow): PiiContext {
  return {
    name: row.recipient_name ?? undefined,
    phone: row.phone ?? undefined,
    addressLine1: row.address_line1 ?? undefined,
    pincode: row.pincode ?? undefined,
  };
}

function makeTms(apiKey: string, deps: ServiceDeps): ConversationTms {
  if (deps.tmsFactory) return deps.tmsFactory(apiKey);
  return new TmsClient({ apiKey });
}

async function recordEvents(
  awb: string,
  conversationId: string,
  events: EngineEvent[],
): Promise<void> {
  for (const event of events) {
    await query(
      `INSERT INTO events (awb, conversation_id, type, payload)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [
        awb,
        conversationId,
        event.type,
        JSON.stringify(redactForLogs(event.payload ?? {})),
      ],
    );
  }
}

async function insertMessage(
  conversationId: string,
  role: "customer" | "agent" | "human",
  text: string,
  maskedText: string,
): Promise<void> {
  await query(
    `INSERT INTO messages (conversation_id, role, text, masked_text)
     VALUES ($1, $2, $3, $4)`,
    [conversationId, role, text, maskedText],
  );
}

async function upsertShipment(ndr: NdrEvent, optedOut: boolean): Promise<void> {
  await query(
    `INSERT INTO shipments (
       awb, brand, status, payment_mode, cod_amount,
       recipient_name, phone, address_line1, city, pincode, opted_out, updated_at
     )
     VALUES ($1, $2, 'NDR', $3, $4, $5, $6, $7, $8, $9, $10, NOW())
     ON CONFLICT (awb) DO UPDATE SET
       brand = EXCLUDED.brand,
       payment_mode = EXCLUDED.payment_mode,
       cod_amount = EXCLUDED.cod_amount,
       recipient_name = COALESCE(EXCLUDED.recipient_name, shipments.recipient_name),
       phone = COALESCE(EXCLUDED.phone, shipments.phone),
       address_line1 = COALESCE(EXCLUDED.address_line1, shipments.address_line1),
       city = COALESCE(EXCLUDED.city, shipments.city),
       pincode = COALESCE(EXCLUDED.pincode, shipments.pincode),
       opted_out = shipments.opted_out OR EXCLUDED.opted_out,
       updated_at = NOW()`,
    [
      ndr.awb,
      ndr.brand,
      ndr.payment_mode,
      ndr.cod_amount,
      ndr.customer?.name ?? null,
      ndr.customer?.phone ?? null,
      ndr.address?.line1 ?? null,
      ndr.address?.city ?? null,
      ndr.address?.pincode ?? null,
      optedOut,
    ],
  );
}

async function upsertNdrEvent(ndr: NdrEvent): Promise<void> {
  await query(
    `INSERT INTO ndr_events (
       ndr_id, awb, brand, reason_code, attempt_no, attempted_at, raw, status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
     ON CONFLICT (ndr_id) DO UPDATE SET
       raw = EXCLUDED.raw,
       status = EXCLUDED.status`,
    [
      ndr.ndr_id,
      ndr.awb,
      ndr.brand,
      ndr.reason_code,
      ndr.attempt_no,
      ndr.attempted_at,
      JSON.stringify(ndr),
      ndr.status ?? "open",
    ],
  );
}

export async function startConversationForAwb(
  input: { awb: string; tmsApiKey: string },
  deps: ServiceDeps = {},
): Promise<StartedConversation> {
  const tms = makeTms(input.tmsApiKey, deps);
  const ndr = await tms.getNdrByAwb(input.awb);
  if (!ndr) {
    throw new ServiceError(404, "NDR_NOT_FOUND", `No NDR found for AWB ${input.awb}`);
  }

  const optout = await query<{ reference: string }>(
    `SELECT reference FROM optouts
     WHERE reference = $1 AND reference_type = 'awb'
     LIMIT 1`,
    [input.awb],
  );
  const optedOut = (optout.rowCount ?? 0) > 0;

  await upsertShipment(ndr, optedOut);
  await upsertNdrEvent(ndr);

  if (optedOut) {
    const language = initialLanguage(ndr.customer?.preferred_language);
    const inserted = await query<{ id: string }>(
      `INSERT INTO conversations (
         awb, tms_api_key, reason_code, language, state, context, outcome, needs_human, mode
       )
       VALUES ($1, $2, $3, $4, 'opted_out', $5::jsonb, 'opt_out', FALSE, 'bot')
       RETURNING id::text AS id`,
      [
        ndr.awb,
        input.tmsApiKey,
        ndr.reason_code,
        language,
        JSON.stringify({ collected: {}, lastPolicy: "opt_out", reminderSent: true }),
      ],
    );
    const conversationId = inserted.rows[0].id;
    await query(
      `UPDATE shipments SET opted_out = TRUE, updated_at = NOW() WHERE awb = $1`,
      [ndr.awb],
    );
    await recordEvents(ndr.awb, conversationId, [
      { type: "conversation.suppressed_opt_out" },
    ]);
    return {
      conversationId,
      messages: [],
      state: "opted_out",
      outcome: "opt_out",
    };
  }

  const events: EngineEvent[] = [];
  const engine = new ConversationEngine({
    tms,
    llm: deps.llm ?? createLLMProvider(),
    now: deps.now,
    events: (event) => {
      events.push(event);
    },
  });

  const turn = await engine.startConversation({
    awb: ndr.awb,
    brand: ndr.brand,
    reasonCode: ndr.reason_code,
    city: ndr.address?.city ?? "",
    preferredLanguage: ndr.customer?.preferred_language ?? null,
  });

  const inserted = await query<{ id: string }>(
    `INSERT INTO conversations (
       awb, tms_api_key, reason_code, language, state, context, outcome, needs_human, mode
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, 'bot')
     RETURNING id::text AS id`,
    [
      ndr.awb,
      input.tmsApiKey,
      ndr.reason_code,
      turn.state.language,
      turn.state.state,
      JSON.stringify(turn.state.context),
      turn.state.outcome,
      turn.state.needsHuman ?? false,
    ],
  );
  const conversationId = inserted.rows[0].id;
  const pii: PiiContext = {
    name: ndr.customer?.name,
    phone: ndr.customer?.phone,
    addressLine1: ndr.address?.line1,
    pincode: ndr.address?.pincode,
  };

  for (const text of turn.messages) {
    await insertMessage(
      conversationId,
      "agent",
      text,
      maskMessage(text, pii, turn.state.context.collected),
    );
  }

  await recordEvents(ndr.awb, conversationId, events);

  await query(
    `INSERT INTO jobs (type, conversation_id, run_at)
     VALUES ('reminder', $1, NOW() + ($2 * INTERVAL '1 millisecond'))`,
    [conversationId, reminderDelayMs()],
  );

  return {
    conversationId,
    messages: turn.messages,
    state: turn.state.state,
    outcome: turn.state.outcome,
  };
}

export async function handleCustomerMessage(
  input: { conversationId: string; text: string },
  deps: ServiceDeps = {},
): Promise<MessageResult> {
  if (!isUuid(input.conversationId)) {
    throw new ServiceError(404, "CONVERSATION_NOT_FOUND", "Conversation not found");
  }

  const result = await query<ConversationRow>(
    `SELECT c.id::text AS id, c.awb, c.tms_api_key, c.reason_code, c.language,
            c.state, c.context, c.outcome, c.mode, c.needs_human,
            s.brand, s.city, s.address_line1, s.pincode, s.phone, s.recipient_name
     FROM conversations c
     JOIN shipments s ON s.awb = c.awb
     WHERE c.id = $1`,
    [input.conversationId],
  );
  const row = result.rows[0];
  if (!row) {
    throw new ServiceError(404, "CONVERSATION_NOT_FOUND", "Conversation not found");
  }

  const pii = piiFromRow(row);
  const context = normalizeContext(row.context);
  const customerMasked = maskMessage(input.text, pii, context.collected);
  await insertMessage(input.conversationId, "customer", input.text, customerMasked);

  await query(
    `UPDATE jobs SET status = 'cancelled', updated_at = NOW()
     WHERE conversation_id = $1 AND type = 'reminder' AND status = 'pending'`,
    [input.conversationId],
  );

  if (row.mode === "human") {
    await recordEvents(row.awb, input.conversationId, [{ type: "message.in" }]);
    await query(
      `UPDATE conversations SET needs_human = TRUE, updated_at = NOW() WHERE id = $1`,
      [input.conversationId],
    );
    return {
      conversationId: input.conversationId,
      messages: [],
      state: row.state as ConversationPhase,
      outcome: row.outcome,
    };
  }

  const apiKey = row.tms_api_key ?? process.env.TMS_SANDBOX_KEY ?? "";
  if (!apiKey) {
    throw new ServiceError(500, "TMS_KEY_MISSING", "No TMS API key for conversation");
  }

  const tms = makeTms(apiKey, deps);
  const events: EngineEvent[] = [];
  const engine = new ConversationEngine({
    tms,
    llm: deps.llm ?? createLLMProvider(),
    now: deps.now,
    events: (event) => {
      events.push(event);
    },
  });

  const snapshot: ConversationSnapshot = {
    awb: row.awb,
    brand: row.brand,
    reasonCode: row.reason_code,
    city: row.city ?? "",
    language: (row.language as SupportedLanguage) ?? "en",
    state: row.state as ConversationPhase,
    context,
    outcome: row.outcome,
    needsHuman: row.needs_human,
  };

  const turn = await engine.handleMessage(snapshot, input.text, pii);

  for (const text of turn.messages) {
    await insertMessage(
      input.conversationId,
      "agent",
      text,
      maskMessage(text, pii, turn.state.context.collected),
    );
  }

  await query(
    `UPDATE conversations
     SET language = $2,
         state = $3,
         context = $4::jsonb,
         outcome = $5,
         needs_human = $6,
         resolved_at = CASE
           WHEN resolved_at IS NULL AND $5::text IS NOT NULL THEN NOW()
           ELSE resolved_at
         END,
         updated_at = NOW()
     WHERE id = $1`,
    [
      input.conversationId,
      turn.state.language,
      turn.state.state,
      JSON.stringify(turn.state.context),
      turn.state.outcome,
      turn.state.needsHuman ?? false,
    ],
  );

  await recordEvents(row.awb, input.conversationId, events);
  await applyOutcome(row.awb, turn.state);

  return {
    conversationId: input.conversationId,
    messages: turn.messages,
    state: turn.state.state,
    outcome: turn.state.outcome,
  };
}

async function applyOutcome(
  awb: string,
  state: ConversationSnapshot,
): Promise<void> {
  const collected = state.context.collected;
  switch (state.outcome) {
    case "opt_out":
      await query(
        `UPDATE shipments SET opted_out = TRUE, updated_at = NOW() WHERE awb = $1`,
        [awb],
      );
      await query(
        `INSERT INTO optouts (reference, reference_type)
         VALUES ($1, 'awb')
         ON CONFLICT (reference) DO NOTHING`,
        [awb],
      );
      break;
    case "reattempt":
      if (collected.date && collected.slot) {
        await query(
          `UPDATE shipments
           SET next_attempt_date = $2::date, next_attempt_slot = $3,
               status = 'REATTEMPT_SCHEDULED', updated_at = NOW()
           WHERE awb = $1`,
          [awb, collected.date, collected.slot],
        );
      }
      break;
    case "address_update":
      if (collected.line1 && collected.landmark && collected.pincode) {
        await query(
          `UPDATE shipments
           SET address_line1 = $2, landmark = $3,
               city = COALESCE($4, city), pincode = $5,
               status = 'ADDRESS_UPDATED', updated_at = NOW()
           WHERE awb = $1`,
          [
            awb,
            collected.line1,
            collected.landmark,
            collected.city ?? null,
            collected.pincode,
          ],
        );
      }
      break;
    case "prepaid":
      await query(
        `UPDATE shipments SET payment_mode = 'PREPAID', updated_at = NOW()
         WHERE awb = $1`,
        [awb],
      );
      break;
    case "rto":
      await query(
        `UPDATE shipments SET status = 'RTO', updated_at = NOW() WHERE awb = $1`,
        [awb],
      );
      break;
  }
}

export async function getConversationView(
  conversationId: string,
): Promise<ConversationView | null> {
  if (!isUuid(conversationId)) return null;

  const conversationResult = await query<{
    id: string;
    awb: string;
    brand: string;
    language: string;
    state: string;
    outcome: string | null;
    mode: string;
    needs_human: boolean;
    created_at: Date;
  }>(
    `SELECT c.id::text AS id, c.awb, s.brand, c.language, c.state, c.outcome,
            c.mode, c.needs_human, c.created_at
     FROM conversations c
     JOIN shipments s ON s.awb = c.awb
     WHERE c.id = $1`,
    [conversationId],
  );
  const conversation = conversationResult.rows[0];
  if (!conversation) return null;

  const messageResult = await query<{
    id: string;
    role: string;
    text: string;
    created_at: Date;
  }>(
    `SELECT id::text AS id, role, text, created_at
     FROM messages
     WHERE conversation_id = $1
     ORDER BY created_at ASC, id ASC`,
    [conversationId],
  );

  return {
    conversationId: conversation.id,
    awb: conversation.awb,
    brand: conversation.brand,
    language: conversation.language,
    state: conversation.state,
    outcome: conversation.outcome,
    mode: conversation.mode,
    needsHuman: conversation.needs_human,
    createdAt: new Date(conversation.created_at).toISOString(),
    messages: messageResult.rows.map((message) => ({
      id: message.id,
      role: message.role,
      text: message.text,
      createdAt: new Date(message.created_at).toISOString(),
    })),
  };
}
