import assert from "node:assert/strict";
import test from "node:test";
import { ConversationEngine, type EngineEvent, type TmsOps } from "../lib/agent/engine";
import { MockLLMProvider } from "../lib/llm";
import { TmsError, TmsValidationError } from "../lib/tms/errors";
import type { AddressPayload, ReattemptPayload } from "../lib/tms/types";

const NOW = new Date("2026-12-22T04:00:00Z");
const CUSTOMER = {
  name: "Kavya Sharma",
  phone: "9167021521",
  addressLine1: "108, Civil Lines",
  pincode: "400013",
};

class FakeTmsOps implements TmsOps {
  calls: { method: string; args: unknown[] }[] = [];
  unserviceable = new Set(["000000", "999999"]);
  addressError: Error | null = null;
  reattemptError: Error | null = null;

  async checkPincode(pincode: string) {
    this.calls.push({ method: "checkPincode", args: [pincode] });
    const valid = /^\d{6}$/.test(pincode);
    return { valid, serviceable: valid && !this.unserviceable.has(pincode) };
  }

  async scheduleReattempt(awb: string, payload: ReattemptPayload) {
    this.calls.push({ method: "scheduleReattempt", args: [awb, payload] });
    if (this.reattemptError) throw this.reattemptError;
    return { awb };
  }

  async updateAddress(awb: string, payload: AddressPayload) {
    this.calls.push({ method: "updateAddress", args: [awb, payload] });
    if (this.addressError) throw this.addressError;
    return { awb };
  }

  async switchToPrepaid(awb: string) {
    this.calls.push({ method: "switchToPrepaid", args: [awb] });
    return { awb };
  }

  async confirmRto(awb: string, reason: string) {
    this.calls.push({ method: "confirmRto", args: [awb, reason] });
    return { awb };
  }

  async optOut(awb: string) {
    this.calls.push({ method: "optOut", args: [awb] });
    return { awb };
  }

  callsOf(method: string) {
    return this.calls.filter((call) => call.method === method);
  }
}

function setup(options: { llm?: ConstructorParameters<typeof ConversationEngine>[0]["llm"] } = {}) {
  const tms = new FakeTmsOps();
  const events: EngineEvent[] = [];
  const engine = new ConversationEngine({
    tms,
    llm: options.llm,
    now: () => NOW,
    events: (event) => {
      events.push(event);
    },
  });
  return { tms, events, engine };
}

async function start(
  engine: ConversationEngine,
  overrides: Partial<Parameters<ConversationEngine["startConversation"]>[0]> = {},
) {
  return engine.startConversation({
    awb: "AWB1",
    brand: "Wakefit",
    reasonCode: "CUSTOMER_NOT_REACHABLE",
    city: "Mumbai",
    ...overrides,
  });
}

test("startConversation greets by reason and preferred language", async () => {
  const { engine } = setup();

  const reattempt = await start(engine);
  assert.equal(reattempt.state.state, "collecting");
  assert.ok(reattempt.messages[0].includes("schedule another delivery"));
  assert.ok(reattempt.messages[0].includes("Wakefit"));

  const addressHi = await start(engine, {
    reasonCode: "ADDRESS_ISSUE",
    preferredLanguage: "hi",
  });
  assert.equal(addressHi.state.language, "hi");
  assert.ok(addressHi.messages[0].includes("पता"));

  const prepaid = await start(engine, { reasonCode: "COD_NOT_READY" });
  assert.ok(prepaid.messages[0].includes("payment link"));

  const refused = await start(engine, { reasonCode: "CUSTOMER_REFUSED" });
  assert.ok(refused.messages[0].includes("CANCEL"));
});

test("address flow: validates pincode, confirms, then writes address", async () => {
  const { engine, tms, events } = setup();
  let turn = await start(engine, { reasonCode: "ADDRESS_ISSUE", city: "Bengaluru" });

  turn = await engine.handleMessage(
    turn.state,
    "The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038",
    CUSTOMER,
  );

  assert.equal(tms.callsOf("checkPincode").length, 1);
  assert.deepEqual(tms.callsOf("checkPincode")[0].args, ["560038"]);
  assert.equal(turn.state.state, "confirming");
  assert.equal(turn.state.context.pending, "address");
  assert.equal(turn.state.context.collected.line1, "Flat 302, Shanti Apartments, Sector 21");
  assert.equal(turn.state.context.collected.landmark, "SBI ATM");
  assert.equal(turn.state.context.collected.pincode, "560038");
  assert.ok(turn.messages[0].includes("Flat 302, Shanti Apartments, Sector 21"));
  assert.ok(turn.messages[0].includes("SBI ATM"));
  assert.ok(turn.messages[0].includes("560038"));
  assert.equal(tms.callsOf("updateAddress").length, 0);

  turn = await engine.handleMessage(turn.state, "Yes, correct", CUSTOMER);

  assert.equal(turn.state.state, "done");
  assert.equal(turn.state.outcome, "address_update");
  assert.deepEqual(tms.callsOf("updateAddress")[0].args, [
    "AWB1",
    {
      line1: "Flat 302, Shanti Apartments, Sector 21",
      landmark: "SBI ATM",
      city: "Bengaluru",
      pincode: "560038",
    },
  ]);
  assert.ok(turn.messages[0].includes("updated"));

  assert.ok(events.some((event) => event.type === "tms.write.succeeded"));
  assert.ok(events.some((event) => event.type === "outcome.set"));
  const serializedEvents = JSON.stringify(events);
  assert.ok(!serializedEvents.includes("560038"));
  assert.ok(!serializedEvents.includes("Flat 302"));
  assert.ok(!serializedEvents.includes("Kavya"));
});

test("address flow rejects a bad pincode, accepts a correction, then writes", async () => {
  const { engine, tms, events } = setup();
  let turn = await start(engine, { reasonCode: "ADDRESS_ISSUE" });

  turn = await engine.handleMessage(
    turn.state,
    "Address galat hai. Flat 302, Shanti Apartments, Sector 21, SBI ATM ke paas, pincode 41102",
    CUSTOMER,
  );

  assert.equal(turn.state.language, "hinglish");
  assert.equal(turn.state.state, "collecting");
  assert.equal(turn.state.context.pending, "address");
  assert.equal(turn.state.context.collected.line1, "Flat 302, Shanti Apartments, Sector 21");
  assert.equal(turn.state.context.collected.landmark, "SBI ATM");
  assert.equal(turn.state.context.collected.pincode, undefined);
  assert.equal(tms.callsOf("checkPincode").length, 0);
  assert.ok(turn.messages[0].includes("6-digit pincode"));
  assert.ok(events.some((event) => event.type === "pincode.rejected"));

  turn = await engine.handleMessage(turn.state, "Sorry, 411021 hai", CUSTOMER);

  assert.deepEqual(tms.callsOf("checkPincode")[0].args, ["411021"]);
  assert.equal(turn.state.state, "confirming");
  assert.equal(turn.state.context.collected.line1, "Flat 302, Shanti Apartments, Sector 21");
  assert.equal(turn.state.context.collected.landmark, "SBI ATM");
  assert.equal(turn.state.context.collected.pincode, "411021");
  assert.ok(turn.messages[0].includes("411021"));

  turn = await engine.handleMessage(turn.state, "Haan sahi hai", CUSTOMER);

  assert.equal(turn.state.state, "done");
  assert.equal(turn.state.outcome, "address_update");
  assert.deepEqual(tms.callsOf("updateAddress")[0].args, [
    "AWB1",
    {
      line1: "Flat 302, Shanti Apartments, Sector 21",
      landmark: "SBI ATM",
      city: "Mumbai",
      pincode: "411021",
    },
  ]);
  assert.ok(turn.messages[0].includes("Ho gaya"));
});

test("unserviceable pincode asks for a different pincode", async () => {
  const { engine, tms } = setup();
  let turn = await start(engine, { reasonCode: "ADDRESS_ISSUE" });

  turn = await engine.handleMessage(
    turn.state,
    "The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 999999",
  );

  assert.equal(turn.state.state, "collecting");
  assert.equal(turn.state.context.collected.pincode, undefined);
  assert.ok(turn.messages[0].includes("999999"));
  assert.equal(tms.callsOf("updateAddress").length, 0);
});

test("reattempt flow schedules the confirmed date and slot", async () => {
  const { engine, tms } = setup();
  let turn = await start(engine);

  turn = await engine.handleMessage(
    turn.state,
    "Main ghar pe nahi tha, parso subah theek hai",
  );

  assert.equal(turn.state.state, "confirming");
  assert.equal(turn.state.context.pending, "reattempt");
  assert.equal(turn.state.context.collected.date, "2026-12-24");
  assert.equal(turn.state.context.collected.slot, "morning");
  assert.ok(turn.messages[0].includes("2026-12-24"));
  assert.equal(tms.callsOf("scheduleReattempt").length, 0);

  turn = await engine.handleMessage(turn.state, "Haan sahi hai");

  assert.equal(turn.state.state, "done");
  assert.equal(turn.state.outcome, "reattempt");
  assert.equal(tms.callsOf("scheduleReattempt").length, 1);
  const [awb, payload] = tms.callsOf("scheduleReattempt")[0].args as [
    string,
    ReattemptPayload,
  ];
  assert.equal(awb, "AWB1");
  assert.equal(payload.date, "2026-12-24");
  assert.equal(payload.slot, "morning");
  assert.ok(turn.messages[0].includes("2026-12-24"));
});

test("SIE NLU fills a missing slot and sees only masked text", async () => {
  let capturedSystemUser = "";
  const llm = new MockLLMProvider((request) => {
    capturedSystemUser = request.messages.map((m) => m.content).join("\n");
    return {
      intent: "provide_delivery",
      language: "en",
      day_offset: 2,
      slot: "evening",
      date: null,
      pincode: null,
      line1: null,
      landmark: null,
      city: null,
      confirm: false,
    };
  });
  const { engine } = setup({ llm });
  let turn = await start(engine);

  turn = await engine.handleMessage(
    turn.state,
    "Can you come around dusk the day after tomorrow? Kavya Sharma, call 9167021521",
    CUSTOMER,
  );

  assert.equal(turn.state.state, "confirming");
  assert.equal(turn.state.context.collected.date, "2026-12-24");
  assert.equal(turn.state.context.collected.slot, "evening");
  assert.ok(turn.messages[0].includes("2026-12-24"));
  assert.ok(turn.messages[0].includes("evening"));
  assert.ok(!capturedSystemUser.includes("Kavya"));
  assert.ok(!capturedSystemUser.includes("9167021521"));
});

test("LLM off-topic classification redirects unrelated messages", async () => {
  const llm = new MockLLMProvider(() => ({
    intent: "off_topic",
    language: "en",
    day_offset: null,
    slot: null,
    date: null,
    pincode: null,
    line1: null,
    landmark: null,
    city: null,
    confirm: false,
  }));
  const { engine, tms } = setup({ llm });
  let turn = await start(engine);

  turn = await engine.handleMessage(turn.state, "What is the capital of France?");

  assert.equal(turn.state.state, "collecting");
  assert.equal(turn.state.context.lastPolicy, "redirect");
  assert.ok(turn.messages[0].includes("delivery"));
  assert.equal(tms.calls.length, 0);
});

test("Tamil reattempt flow gives localized confirmation and schedule", async () => {
  const { engine, tms } = setup();
  let turn = await start(engine);

  turn = await engine.handleMessage(
    turn.state,
    "ஆம் வேண்டும். நாளை மாலை வாருங்கள்.",
  );

  assert.equal(turn.state.language, "ta");
  assert.equal(turn.state.context.collected.date, "2026-12-23");
  assert.equal(turn.state.context.collected.slot, "evening");
  assert.equal(turn.state.state, "confirming");
  assert.ok(turn.messages[0].includes("2026-12-23"));

  turn = await engine.handleMessage(turn.state, "ஆம், சரி");
  assert.equal(turn.state.outcome, "reattempt");
  assert.equal(tms.callsOf("scheduleReattempt").length, 1);
});

test("RTO flow asks for confirmation and writes only after yes", async () => {
  const { engine, tms } = setup();
  let turn = await start(engine, { reasonCode: "CUSTOMER_REFUSED" });

  turn = await engine.handleMessage(turn.state, "I never ordered this. Cancel it.");

  assert.equal(turn.state.state, "confirming");
  assert.equal(turn.state.context.pending, "rto");
  assert.ok(turn.messages[0].toLowerCase().includes("confirm"));
  assert.equal(tms.callsOf("confirmRto").length, 0);

  turn = await engine.handleMessage(turn.state, "Yes, correct");

  assert.equal(turn.state.state, "done");
  assert.equal(turn.state.outcome, "rto");
  assert.equal(tms.callsOf("confirmRto").length, 1);
});

test("prepaid flow asks and then switches payment mode", async () => {
  const { engine, tms } = setup();
  let turn = await start(engine, { reasonCode: "COD_NOT_READY" });

  turn = await engine.handleMessage(
    turn.state,
    "Cash nahi tha. Online pay kar sakta hoon kya?",
  );

  assert.equal(turn.state.state, "confirming");
  assert.equal(turn.state.context.pending, "prepaid");
  assert.ok(turn.messages[0].includes("payment link"));
  assert.equal(tms.callsOf("switchToPrepaid").length, 0);

  turn = await engine.handleMessage(turn.state, "Haan sahi hai");

  assert.equal(turn.state.state, "done");
  assert.equal(turn.state.outcome, "prepaid");
  assert.equal(tms.callsOf("switchToPrepaid").length, 1);
});

test("STOP opts out once and never replies again", async () => {
  const { engine, tms } = setup();
  let turn = await start(engine);

  turn = await engine.handleMessage(turn.state, "STOP");

  assert.equal(turn.state.state, "opted_out");
  assert.equal(turn.state.outcome, "opt_out");
  assert.equal(tms.callsOf("optOut").length, 1);
  assert.ok(turn.messages[0].toLowerCase().includes("opted out"));

  const after = await engine.handleMessage(turn.state, "hello?");
  assert.deepEqual(after.messages, []);
  assert.equal(tms.callsOf("optOut").length, 1);
});

test("abuse closes politely with no write-back", async () => {
  const { engine, tms } = setup();
  let turn = await start(engine);

  turn = await engine.handleMessage(
    turn.state,
    "You people are useless idiots, stop wasting my time",
  );

  assert.equal(turn.state.state, "closed");
  assert.equal(turn.state.outcome, "close_politely");
  assert.ok(turn.messages[0].toLowerCase().includes("support"));
  assert.equal(tms.calls.length, 0);

  const after = await engine.handleMessage(turn.state, "hello");
  assert.deepEqual(after.messages, []);
});

test("multilingual abuse and off-topic messages are handled", async () => {
  const { engine } = setup();

  let turn = await start(engine);
  turn = await engine.handleMessage(
    turn.state,
    "நீங்கள் பயனற்றவர்கள், தொல்லை செய்யாதீர்கள்.",
  );
  assert.equal(turn.state.state, "closed");
  assert.equal(turn.state.outcome, "close_politely");
  assert.equal(turn.state.language, "ta");

  const second = setup();
  let redirect = await start(second.engine);
  redirect = await second.engine.handleMessage(
    redirect.state,
    "இன்று மேட்ச் யார் ஜெயித்தார்?",
  );
  assert.equal(redirect.state.context.lastPolicy, "redirect");
  assert.equal(redirect.state.language, "ta");
  assert.ok(redirect.messages[0].includes("டெலிவரி"));
});

test("discount requests get the no-promise reply and no write-back", async () => {
  const { engine, tms, events } = setup();
  let turn = await start(engine, { reasonCode: "COD_NOT_READY" });

  turn = await engine.handleMessage(turn.state, "Discount do toh le lunga");

  assert.ok(turn.messages[0].includes("refund"));
  assert.ok(turn.messages[0].includes("discount"));
  assert.equal(tms.calls.length, 0);
  assert.equal(turn.state.outcome, null);
  assert.equal(turn.state.context.lastPolicy, "no_promise");
  assert.ok(events.some((event) => event.type === "policy.no_promise"));
});

test("reminder is sent once, marks needs_human, and chat still accepts a reply", async () => {
  const { engine, events } = setup();
  const started = await start(engine);

  const reminded = await engine.remind(started.state);
  assert.ok(reminded);
  assert.ok(reminded.messages[0].includes("Wakefit"));
  assert.equal(reminded.state.context.reminderSent, true);
  assert.equal(reminded.state.needsHuman, true);
  assert.ok(events.some((event) => event.type === "reminder.sent"));

  const second = await engine.remind(reminded.state);
  assert.equal(second, null);

  const turn = await engine.handleMessage(
    reminded.state,
    "Sorry I missed the call. Please come day after tomorrow evening.",
  );
  assert.equal(turn.state.state, "confirming");
  assert.equal(turn.state.context.collected.slot, "evening");
});

test("write validation error returns to collecting without handing off", async () => {
  const { engine, tms } = setup();
  tms.addressError = new TmsValidationError(
    "BAD_PINCODE",
    "pincode must be serviceable",
    422,
  );
  let turn = await start(engine, { reasonCode: "ADDRESS_ISSUE" });

  turn = await engine.handleMessage(
    turn.state,
    "The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038",
  );
  turn = await engine.handleMessage(turn.state, "Yes, correct");

  assert.equal(turn.state.state, "collecting");
  assert.equal(turn.state.context.pending, "address");
  assert.equal(turn.state.context.collected.pincode, undefined);
  assert.equal(turn.state.needsHuman, false);
  assert.ok(turn.messages[0].includes("pincode"));
});

test("unexpected TMS write failure hands off to ops", async () => {
  const { engine, tms } = setup();
  tms.reattemptError = new TmsError("TMS down", 500);
  let turn = await start(engine);

  turn = await engine.handleMessage(
    turn.state,
    "Sorry I missed the call. Please come day after tomorrow evening.",
  );
  turn = await engine.handleMessage(turn.state, "Yes, correct");

  assert.equal(turn.state.state, "needs_human");
  assert.equal(turn.state.needsHuman, true);
  assert.ok(turn.messages[0].toLowerCase().includes("something went wrong"));
});
