import assert from "node:assert/strict";
import test from "node:test";
import {
  getConversationView,
  handleCustomerMessage,
  ServiceError,
  startConversationForAwb,
  type ConversationTms,
} from "../lib/agent/service";
import { query } from "../lib/db";
import { MockLLMProvider } from "../lib/llm";
import type { AddressPayload, NdrEvent, ReattemptPayload } from "../lib/tms/types";

const hasDb = Boolean(process.env.DATABASE_URL);
const NOW = new Date("2026-12-22T04:00:00Z");
const API_KEY = "test-tms-key";

function makeNdr(awb: string, reasonCode = "ADDRESS_ISSUE"): NdrEvent {
  return {
    ndr_id: `NDR-${awb}`,
    awb,
    brand: "Wakefit",
    reason_code: reasonCode,
    courier_remark: "test",
    attempt_no: 1,
    attempted_at: "2026-12-21T10:00:00.000Z",
    payment_mode: "COD",
    cod_amount: 499,
    customer: {
      name: "Kavya Sharma",
      phone: "9167021521",
      preferred_language: null,
    },
    address: {
      line1: "108, Civil Lines",
      city: "Bengaluru",
      pincode: "400013",
    },
    items: [],
    status: "open",
  };
}

class FakeServiceTms implements ConversationTms {
  ndr: NdrEvent | null;
  calls: { method: string; args: unknown[] }[] = [];

  constructor(ndr: NdrEvent | null) {
    this.ndr = ndr;
  }

  async getNdrByAwb(awb: string) {
    return this.ndr && this.ndr.awb === awb ? this.ndr : null;
  }

  async checkPincode(pincode: string) {
    this.calls.push({ method: "checkPincode", args: [pincode] });
    const valid = /^\d{6}$/.test(pincode);
    return { valid, serviceable: valid && pincode !== "999999" };
  }

  async scheduleReattempt(awb: string, payload: ReattemptPayload) {
    this.calls.push({ method: "scheduleReattempt", args: [awb, payload] });
    return {};
  }

  async updateAddress(awb: string, payload: AddressPayload) {
    this.calls.push({ method: "updateAddress", args: [awb, payload] });
    return {};
  }

  async switchToPrepaid(awb: string) {
    this.calls.push({ method: "switchToPrepaid", args: [awb] });
    return {};
  }

  async confirmRto(awb: string, reason: string) {
    this.calls.push({ method: "confirmRto", args: [awb, reason] });
    return {};
  }

  async optOut(awb: string) {
    this.calls.push({ method: "optOut", args: [awb] });
    return {};
  }
}

async function cleanup(awb: string): Promise<void> {
  await query(`DELETE FROM events WHERE awb = $1`, [awb]);
  await query(
    `DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE awb = $1)`,
    [awb],
  );
  await query(
    `DELETE FROM jobs WHERE conversation_id IN (SELECT id FROM conversations WHERE awb = $1)`,
    [awb],
  );
  await query(`DELETE FROM conversations WHERE awb = $1`, [awb]);
  await query(`DELETE FROM optouts WHERE reference = $1`, [awb]);
  await query(`DELETE FROM write_ops WHERE awb = $1`, [awb]);
  await query(`DELETE FROM ndr_events WHERE awb = $1`, [awb]);
  await query(`DELETE FROM shipments WHERE awb = $1`, [awb]);
}

test("service persists address flow, masks events, cancels reminder, writes outcome", { skip: !hasDb }, async () => {
  const awb = `AWBSVC${Date.now()}`;
  const tms = new FakeServiceTms(makeNdr(awb));
  const deps = {
    tmsFactory: () => tms,
    llm: new MockLLMProvider(),
    now: () => NOW,
  };

  try {
    await cleanup(awb);

    const started = await startConversationForAwb(
      { awb, tmsApiKey: API_KEY },
      deps,
    );
    assert.equal(started.messages.length, 1);
    assert.ok(started.messages[0].includes("Wakefit"));
    assert.equal(started.state, "collecting");

    const conversation = await query<{
      state: string;
      language: string;
      tms_api_key: string;
      outcome: string | null;
    }>(
      `SELECT state, language, tms_api_key, outcome
       FROM conversations WHERE id = $1`,
      [started.conversationId],
    );
    assert.equal(conversation.rows[0].state, "collecting");
    assert.equal(conversation.rows[0].language, "en");
    assert.equal(conversation.rows[0].tms_api_key, API_KEY);

    const jobs = await query<{ status: string }>(
      `SELECT status FROM jobs WHERE conversation_id = $1 AND type = 'reminder'`,
      [started.conversationId],
    );
    assert.equal(jobs.rows.length, 1);
    assert.equal(jobs.rows[0].status, "pending");

    const confirm = await handleCustomerMessage(
      {
        conversationId: started.conversationId,
        text: "The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038",
      },
      deps,
    );
    assert.equal(confirm.state, "confirming");
    assert.ok(confirm.messages[0].includes("Flat 302, Shanti Apartments, Sector 21"));
    assert.ok(tms.calls.some((call) => call.method === "checkPincode"));
    assert.equal(
      tms.calls.filter((call) => call.method === "updateAddress").length,
      0,
    );

    const cancelledJobs = await query<{ status: string }>(
      `SELECT status FROM jobs WHERE conversation_id = $1 AND type = 'reminder'`,
      [started.conversationId],
    );
    assert.equal(cancelledJobs.rows[0].status, "cancelled");

    const events = await query<{ type: string; payload: unknown }>(
      `SELECT type, payload FROM events WHERE conversation_id = $1 ORDER BY id`,
      [started.conversationId],
    );
    assert.ok(events.rows.some((row) => row.type === "pincode.checked"));
    const serialized = JSON.stringify(events.rows);
    assert.ok(!serialized.includes("560038"));
    assert.ok(!serialized.includes("Flat 302"));
    assert.ok(!serialized.includes("Kavya"));

    const done = await handleCustomerMessage(
      { conversationId: started.conversationId, text: "Yes, correct" },
      deps,
    );
    assert.equal(done.state, "done");
    assert.equal(done.outcome, "address_update");
    assert.equal(
      tms.calls.filter((call) => call.method === "updateAddress").length,
      1,
    );

    const finalConversation = await query<{
      state: string;
      outcome: string | null;
      resolved_at: Date | null;
    }>(
      `SELECT state, outcome, resolved_at FROM conversations WHERE id = $1`,
      [started.conversationId],
    );
    assert.equal(finalConversation.rows[0].state, "done");
    assert.equal(finalConversation.rows[0].outcome, "address_update");
    assert.ok(finalConversation.rows[0].resolved_at);

    const shipment = await query<{ address_line1: string; pincode: string }>(
      `SELECT address_line1, pincode FROM shipments WHERE awb = $1`,
      [awb],
    );
    assert.equal(shipment.rows[0].address_line1, "Flat 302, Shanti Apartments, Sector 21");
    assert.equal(shipment.rows[0].pincode, "560038");

    const view = await getConversationView(started.conversationId);
    assert.ok(view);
    assert.equal(view.outcome, "address_update");
    assert.deepEqual(
      view.messages.map((message) => message.role),
      ["agent", "customer", "agent", "customer", "agent"],
    );
  } finally {
    await cleanup(awb);
  }
});

test("service persists STOP opt-out and suppresses future contact", { skip: !hasDb }, async () => {
  const awb = `AWBSVC${Date.now()}B`;
  const tms = new FakeServiceTms(makeNdr(awb, "CUSTOMER_NOT_REACHABLE"));
  const deps = {
    tmsFactory: () => tms,
    llm: new MockLLMProvider(),
    now: () => NOW,
  };

  try {
    await cleanup(awb);

    const started = await startConversationForAwb(
      { awb, tmsApiKey: API_KEY },
      deps,
    );
    const stopped = await handleCustomerMessage(
      { conversationId: started.conversationId, text: "STOP" },
      deps,
    );
    assert.equal(stopped.state, "opted_out");
    assert.equal(stopped.outcome, "opt_out");
    assert.equal(
      tms.calls.filter((call) => call.method === "optOut").length,
      1,
    );

    const optouts = await query(`SELECT reference FROM optouts WHERE reference = $1`, [awb]);
    assert.equal(optouts.rows.length, 1);

    const shipment = await query<{ opted_out: boolean }>(
      `SELECT opted_out FROM shipments WHERE awb = $1`,
      [awb],
    );
    assert.equal(shipment.rows[0].opted_out, true);

    const restarted = await startConversationForAwb(
      { awb, tmsApiKey: API_KEY },
      deps,
    );
    assert.deepEqual(restarted.messages, []);
    assert.equal(restarted.state, "opted_out");
    assert.equal(
      tms.calls.filter((call) => call.method === "optOut").length,
      1,
    );
  } finally {
    await cleanup(awb);
  }
});

test("service leaves human-handled conversations to ops", { skip: !hasDb }, async () => {
  const awb = `AWBSVC${Date.now()}C`;
  const tms = new FakeServiceTms(makeNdr(awb, "CUSTOMER_NOT_REACHABLE"));
  const deps = {
    tmsFactory: () => tms,
    llm: new MockLLMProvider(),
    now: () => NOW,
  };

  try {
    await cleanup(awb);
    const started = await startConversationForAwb(
      { awb, tmsApiKey: API_KEY },
      deps,
    );
    await query(`UPDATE conversations SET mode = 'human' WHERE id = $1`, [
      started.conversationId,
    ]);

    const result = await handleCustomerMessage(
      { conversationId: started.conversationId, text: "hello" },
      deps,
    );
    assert.deepEqual(result.messages, []);
    assert.equal(
      tms.calls.filter((call) => call.method === "updateAddress").length,
      0,
    );

    const messages = await query<{ role: string }>(
      `SELECT role FROM messages WHERE conversation_id = $1`,
      [started.conversationId],
    );
    assert.equal(messages.rows.length, 2);
    assert.equal(messages.rows[1].role, "customer");
  } finally {
    await cleanup(awb);
  }
});

test("service returns not-found errors for missing NDRs and conversations", async () => {
  const tms = new FakeServiceTms(null);
  await assert.rejects(
    () =>
      startConversationForAwb(
        { awb: "MISSING", tmsApiKey: API_KEY },
        { tmsFactory: () => tms, llm: new MockLLMProvider() },
      ),
    (error: unknown) =>
      error instanceof ServiceError && error.status === 404 && error.code === "NDR_NOT_FOUND",
  );

  await assert.rejects(
    () =>
      handleCustomerMessage(
        { conversationId: "not-a-uuid", text: "hi" },
        { tmsFactory: () => tms, llm: new MockLLMProvider() },
      ),
    (error: unknown) =>
      error instanceof ServiceError && error.status === 404 && error.code === "CONVERSATION_NOT_FOUND",
  );

  const view = await getConversationView("not-a-uuid");
  assert.equal(view, null);
});
