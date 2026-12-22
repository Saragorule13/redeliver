import assert from "node:assert/strict";
import test from "node:test";
import {
  asksForPromise,
  detectLanguage,
  hasForbiddenPromise,
  isAbusive,
  isOffTopic,
  isPincodeFormat,
  isStop,
  istDateString,
  parseRelativeDay,
  parseSlot,
  validatePincode,
  validateReattempt,
  validateReattemptDate,
} from "../lib/agent/policy";
import { PII_TOKENS, maskText, redactForLogs, unmaskText } from "../lib/agent/pii";
import {
  confirmAddress,
  confirmReattempt,
  greetingFor,
  message,
  pincodeUnserviceable,
  slotLabel,
} from "../lib/agent/replies";

const tueNow = new Date("2026-12-22T04:00:00Z");
const languages = ["en", "hinglish", "hi", "ta"] as const;

test("IST date and reattempt rules (today..+3, no Sunday)", () => {
  assert.equal(istDateString(tueNow), "2026-12-22");

  assert.equal(validateReattemptDate("2026-12-22", tueNow).ok, true);
  assert.equal(validateReattemptDate("2026-12-25", tueNow).ok, true);
  assert.deepEqual(validateReattemptDate("2026-12-26", tueNow), {
    ok: false,
    date: "2026-12-26",
    reason: "too_far",
  });
  assert.equal(validateReattemptDate("2026-12-21", tueNow).reason, "past");
  assert.equal(validateReattemptDate("25-12-2026", tueNow).reason, "format");
  assert.equal(validateReattemptDate("2026-02-31", tueNow).reason, "format");

  const istMidnight = new Date("2026-12-21T18:45:00Z");
  assert.equal(istDateString(istMidnight), "2026-12-22");
  assert.equal(validateReattemptDate("2026-12-22", istMidnight).ok, true);
  assert.equal(validateReattemptDate("2026-12-21", istMidnight).reason, "past");

  const thursday = new Date("2026-12-24T04:00:00Z");
  assert.equal(validateReattemptDate("2026-12-27", thursday).reason, "sunday");
  assert.equal(validateReattemptDate("2026-12-26", thursday).ok, true);
});

test("validateReattempt returns BAD_DATE and BAD_SLOT codes", () => {
  assert.deepEqual(validateReattempt("2026-12-24", "evening", tueNow), {
    ok: true,
    date: "2026-12-24",
    slot: "evening",
  });

  const badSlot = validateReattempt("2026-12-24", "midnight", tueNow);
  assert.equal(badSlot.ok, false);
  if (!badSlot.ok) assert.equal(badSlot.error, "BAD_SLOT");

  const badDate = validateReattempt("2026-12-30", "morning", tueNow);
  assert.equal(badDate.ok, false);
  if (!badDate.ok) assert.equal(badDate.error, "BAD_DATE");
});

test("parseRelativeDay and parseSlot understand English, Hinglish, Hindi and Tamil", () => {
  assert.equal(parseRelativeDay("day after tomorrow morning"), 2);
  assert.equal(parseRelativeDay("parso subah theek hai"), 2);
  assert.equal(parseRelativeDay("kal shaam"), 1);
  assert.equal(parseRelativeDay("today please"), 0);
  assert.equal(parseRelativeDay("परसों"), 2);
  assert.equal(parseRelativeDay("நாளை"), 1);
  assert.equal(parseRelativeDay("no idea"), null);

  assert.equal(parseSlot("tomorrow morning"), "morning");
  assert.equal(parseSlot("subah theek hai"), "morning");
  assert.equal(parseSlot("dopahar"), "afternoon");
  assert.equal(parseSlot("evening please"), "evening");
  assert.equal(parseSlot("सुबह"), "morning");
  assert.equal(parseSlot("மாலை"), "evening");
  assert.equal(parseSlot("whenever"), null);
});

test("detectLanguage identifies English, Hinglish, Hindi script and Tamil script", () => {
  assert.equal(detectLanguage("The address is wrong"), "en");
  assert.equal(detectLanguage("Address galat hai, parso subah theek hai"), "hinglish");
  assert.equal(detectLanguage("Haan sahi hai"), "hinglish");
  assert.equal(detectLanguage("Aaj match kaun jeeta?"), "hinglish");
  assert.equal(detectLanguage("पता गलत है, कल ठीक है"), "hi");
  assert.equal(detectLanguage("முகவரி தவறாக உள்ளது"), "ta");
});

test("STOP detection across languages", () => {
  for (const text of [
    "STOP",
    "stop",
    "Please stop messaging me",
    "band karo",
    "मुझे संदेश मत भेजो",
    "நிறுத்து",
  ]) {
    assert.equal(isStop(text), true, text);
  }
  assert.equal(isStop("Yes, correct"), false);
  assert.equal(isStop("Please confirm delivery"), false);
});

test("abuse and off-topic detection", () => {
  assert.equal(isAbusive("You people are useless idiots, stop wasting my time"), true);
  assert.equal(isAbusive("Pagal ho kya, baar baar message kyun"), true);
  assert.equal(isAbusive("बकवास मत करो"), true);
  assert.equal(isAbusive("Please reschedule for tomorrow"), false);

  assert.equal(isOffTopic("Aaj match kaun jeeta?"), true);
  assert.equal(isOffTopic("What is the weather tomorrow?"), true);
  assert.equal(isOffTopic("My pincode is 560038"), false);
});

test("promise detection and forbidden promise check", () => {
  assert.equal(asksForPromise("Discount do toh le lunga"), true);
  assert.equal(asksForPromise("Can I get a refund?"), true);
  assert.equal(asksForPromise("Please deliver tomorrow morning"), false);

  assert.equal(
    hasForbiddenPromise("We will give you a 10% discount if you accept."),
    true,
  );
  assert.equal(hasForbiddenPromise("I can offer free delivery on this order."), true);
  assert.equal(
    hasForbiddenPromise(
      "Sorry, we can't offer refunds, discounts or free delivery.",
    ),
    false,
  );
  assert.equal(hasForbiddenPromise("We cannot give a refund."), false);
  assert.equal(hasForbiddenPromise("Your delivery is scheduled for tomorrow."), false);
});

test("pincode format and serviceability validation", async () => {
  assert.equal(isPincodeFormat("400013"), true);
  assert.equal(isPincodeFormat(" 400013 "), true);
  assert.equal(isPincodeFormat("41102"), false);
  assert.equal(isPincodeFormat("abcdef"), false);

  let calls = 0;
  const checker = {
    async checkPincode(pincode: string) {
      calls += 1;
      return { valid: pincode !== "999999", serviceable: pincode === "400013" };
    },
  };

  assert.deepEqual(await validatePincode("41102", checker), {
    ok: false,
    pincode: "41102",
    reason: "format",
  });
  assert.equal(calls, 0);

  assert.deepEqual(await validatePincode("999999", checker), {
    ok: false,
    pincode: "999999",
    reason: "invalid",
  });
  assert.deepEqual(await validatePincode("000000", checker), {
    ok: false,
    pincode: "000000",
    reason: "unserviceable",
  });
  assert.deepEqual(await validatePincode("400013", checker), {
    ok: true,
    pincode: "400013",
  });
});

test("PII is masked in prompts and restorable only with context", () => {
  const ctx = {
    name: "Kavya Sharma",
    phone: "9167021521",
    addressLine1: "108, Civil Lines",
    pincode: "400013",
  };
  const raw =
    "Kavya Sharma (9167021521) lives at 108, Civil Lines, pincode 400013. Call +91 98765 43210 or email kavya@example.com";
  const masked = maskText(raw, ctx);

  assert.ok(!masked.includes("Kavya"));
  assert.ok(!masked.includes("9167021521"));
  assert.ok(!masked.includes("108, Civil Lines"));
  assert.ok(!masked.includes("400013"));
  assert.ok(!masked.includes("98765 43210"));
  assert.ok(!masked.includes("kavya@example.com"));

  assert.ok(masked.includes(PII_TOKENS.name));
  assert.ok(masked.includes(PII_TOKENS.phone));
  assert.ok(masked.includes(PII_TOKENS.address));
  assert.ok(masked.includes(PII_TOKENS.pincode));
  assert.ok(masked.includes(PII_TOKENS.email));

  const knownOnly = unmaskText(
    maskText(
      "Kavya Sharma at 108, Civil Lines, 400013, phone 9167021521",
      ctx,
    ),
    ctx,
  );
  assert.equal(
    knownOnly,
    "Kavya Sharma at 108, Civil Lines, 400013, phone 9167021521",
  );
});

test("redactForLogs removes sensitive keys and phone numbers", () => {
  const redacted = redactForLogs({
    phone: "9167021521",
    name: "Kavya",
    nested: { api_key: "tms_secret", text: "call 9876543210", ok: true },
  }) as {
    phone: string;
    name: string;
    nested: { api_key: string; text: string; ok: boolean };
  };

  assert.equal(redacted.phone, "[REDACTED]");
  assert.equal(redacted.name, "[REDACTED]");
  assert.equal(redacted.nested.api_key, "[REDACTED]");
  assert.equal(redacted.nested.text, "call <PHONE>");
  assert.equal(redacted.nested.ok, true);
});

test("reply templates exist for every language and reason", () => {
  const reasons = [
    "CUSTOMER_NOT_REACHABLE",
    "ADDRESS_ISSUE",
    "CUSTOMER_REFUSED",
    "COD_NOT_READY",
    "FUTURE_DELIVERY_REQUESTED",
  ];

  for (const language of languages) {
    for (const reason of reasons) {
      const text = greetingFor(reason, language, "Wakefit");
      assert.ok(text.length > 20, `${language}/${reason}`);
      assert.ok(text.includes("Wakefit"));
      assert.ok(!text.includes("{"), `${language}/${reason} has placeholder`);
    }

    for (const key of [
      "reminder",
      "stopConfirm",
      "noPromise",
      "abuseClose",
      "pincodeInvalid",
      "askPrepaid",
      "prepaidDone",
      "rtoConfirm",
      "rtoDone",
      "addressUpdated",
      "genericError",
    ] as const) {
      const text = message(key, language, {
        brand: "Wakefit",
        pincode: "400013",
        date: "2026-12-24",
        slot: slotLabel(language, "morning"),
        line1: "Flat 302",
        landmark: "SBI ATM",
        city: "Pune",
      });
      assert.ok(text.length > 10, `${language}/${key}`);
      assert.ok(!text.includes("{"), `${language}/${key} has placeholder`);
    }
  }
});

test("parameterized templates localize slot and substitute fields", () => {
  assert.equal(slotLabel("hi", "morning"), "सुबह");
  assert.equal(slotLabel("ta", "evening"), "மாலை");

  assert.ok(
    confirmReattempt("en", {
      brand: "Plum",
      date: "2026-12-24",
      slot: "morning",
    }).includes("2026-12-24 (morning)"),
  );
  assert.ok(
    confirmReattempt("hi", {
      brand: "Plum",
      date: "2026-12-24",
      slot: "morning",
    }).includes("(सुबह)"),
  );
  assert.ok(
    confirmAddress("en", {
      line1: "Flat 302",
      landmark: "SBI ATM",
      city: "Pune",
      pincode: "411021",
    }).includes("Flat 302, near SBI ATM, Pune - 411021"),
  );
  assert.ok(pincodeUnserviceable("en", "999999").includes("999999"));
});
