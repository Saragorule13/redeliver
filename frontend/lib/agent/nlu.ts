import type { LLMProvider } from "../llm";
import {
  asksForPromise,
  detectLanguage,
  isAbusive,
  isOffTopic,
  isStop,
  parseRelativeDay,
  parseSlot,
  type ShippingSlot,
  type SupportedLanguage,
} from "./policy";

export type NluIntent =
  | "provide_delivery"
  | "provide_address"
  | "confirm"
  | "deny_order"
  | "ask_prepaid"
  | "promise_request"
  | "stop"
  | "abuse"
  | "off_topic"
  | "other";

export interface NluResult {
  intent: NluIntent;
  language: SupportedLanguage;
  dayOffset: number | null;
  slot: ShippingSlot | null;
  date: string | null;
  line1: string | null;
  landmark: string | null;
  pincode: string | null;
  city: string | null;
  confirm: boolean | null;
  source: "deterministic" | "llm";
}

const NLU_INTENTS: NluIntent[] = [
  "provide_delivery",
  "provide_address",
  "confirm",
  "deny_order",
  "ask_prepaid",
  "promise_request",
  "stop",
  "abuse",
  "off_topic",
  "other",
];

const SAFETY_INTENTS = new Set<NluIntent>([
  "stop",
  "abuse",
  "off_topic",
  "promise_request",
]);

const PINCODE_KEYWORDS =
  /(?:pincode|pin\s*code|pin|पिनकोड|पिन|பின்கோடு|பின்கோட்)\s*[:#-]?\s*(\d{4,6})/gi;

export function extractPincode(text: string): string | null {
  let last: string | null = null;
  for (const match of text.matchAll(PINCODE_KEYWORDS)) {
    last = match[1];
  }
  if (last) return last;

  const standalone = [...text.matchAll(/(?<!\d)(\d{5,6})(?!\d)/g)];
  return standalone.length ? standalone[standalone.length - 1][1] : null;
}

const LANDMARK_PATTERNS: RegExp[] = [
  /(?:near|beside|opposite|behind|next to|adjacent to)\s+([^,.;\n]+)/i,
  /landmark\s*[:\-]?\s*([^,.;\n]+)/i,
  /([^,.;\n]+?)\s+ke\s+paas/i,
  /([^,.;\n]+?)\s+के\s+पास/,
  /([^,.;\n]+?)\s+அருகில்/,
  /அருகில்\s+([^,.;\n]+)/,
];

function cleanLandmark(raw: string): string {
  const cleaned = raw
    .replace(
      /^(?:landmark|near|beside|opposite|behind|next to|adjacent to)[\s:,-]*/i,
      "",
    )
    .replace(/\s*(?:ke\s+paas|के\s+पास|அருகில்).*$/i, "")
    .replace(/\s+(?:pincode|pin\s*code|pin)\b.*$/i, "")
    .replace(/[,\s.;]+$/, "")
    .trim();
  return cleaned.length >= 2 ? cleaned : "";
}

export function extractLandmark(text: string): string | null {
  for (const pattern of LANDMARK_PATTERNS) {
    const match = pattern.exec(text);
    if (match?.[1]) {
      const cleaned = cleanLandmark(match[1]);
      if (cleaned) return cleaned;
    }
  }
  return null;
}

const ADDRESS_START =
  /(?:Flat|House|Plot|B-\d+|H\.?\s*No\.?|Door|Building|Apartment|Apt|Unit|Block|Villa|Room|Shop)\b/i;

const LANDMARK_CUT_PATTERNS: RegExp[] = [
  /(?:near|beside|opposite|behind|next to|adjacent to)\s+[^,.;\n]+/i,
  /landmark\s*[:\-]?\s*[^,.;\n]+/i,
  /[^,.;\n]+?\s+ke\s+paas/i,
  /[^,.;\n]+?\s+के\s+पास/,
  /[^,.;\n]+?\s+அருகில்/,
  /அருகில்\s+[^,.;\n]+/,
];

const PINCODE_CUT_PATTERNS: RegExp[] = [
  /(?:pincode|pin\s*code|pin|पिनकोड|पिन|பின்கோடு|பின்கோட்)\s*[:#-]?\s*\d{4,6}/i,
  /(?:,\s*)?(?<!\d)\d{5,6}(?!\d)/,
];

export function extractLine1(text: string): string | null {
  let startIndex = -1;
  const matches = [...text.matchAll(new RegExp(ADDRESS_START.source, "gi"))];
  if (matches.length > 0) {
    startIndex = matches[matches.length - 1].index ?? -1;
  }
  if (startIndex < 0) return null;

  const segment = text.slice(startIndex);
  let cutIndex = segment.length;

  for (const pattern of [...LANDMARK_CUT_PATTERNS, ...PINCODE_CUT_PATTERNS]) {
    const match = pattern.exec(segment);
    if (match && match.index !== undefined && match.index > 0) {
      cutIndex = Math.min(cutIndex, match.index);
    }
  }

  const line1 = segment
    .slice(0, cutIndex)
    .replace(/^[\s,;:-]+/, "")
    .replace(/[,\s.;]+$/, "")
    .trim();

  return line1.length >= 2 ? line1 : null;
}

export function detectDenial(text: string): boolean {
  return (
    /never ordered|didn'?t order|did not order|not ordered|don'?t want|do not want|don'?t need|no longer (want|need)|cancel|return it|send it back|take it back/i.test(
      text,
    ) ||
    /order hi nahi kiya|order nahi kiya|nahi chahiye|nahin chahiye|wapas (le|bhej|de)|cancel karo|cancel kar do/i.test(
      text,
    ) ||
    /ऑर्डर नहीं किया|नहीं चाहिए|रद्द|वापस (ले|भेज)/.test(text) ||
    /ஆர்டர் செய்யவில்லை|ரத்து|வேண்டாம்|திருப்பி அனுப்ப|திரும்ப எடுத்து/.test(text)
  );
}

export function detectAffirmative(text: string): boolean {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[.,!?।]+/g, " ")
    .replace(/\s+/g, " ");
  if (!t) return false;
  if (detectDenial(t)) return false;

  return (
    /^(yes|yeah|yep|correct|ok|okay|sure|confirm|confirmed|haan|han|ha|sahi|theek|thik|ji|हाँ|हां|सही|ठीक|ஆம்|ஆமா|சரி)( (correct|sahi|hai|है|सही|சரி))?$/.test(
      t,
    ) ||
    /(?:^|\s)(yes\s+correct|haan\s+sahi\s+hai|haan\s+sahi|sahi\s+hai|हाँ\s+सही\s+है|ஆம்\s+சரி)(?:\s|$)/.test(
      t,
    )
  );
}

export function detectPrepaidIntent(text: string): boolean {
  return /online|upi|prepaid|payment link|pay kar|pay karoon|pay karta|cash nahi|नकद नहीं|ऑनलाइन|भुगतान|ஆன்லைன்|பணம் இல்லை|செலுத்த|payment/i.test(
    text,
  );
}

function hasAddressInfo(text: string): boolean {
  return /address|pata|पता|मुकाम|முகவரி|flat|house|plot|landmark/i.test(text);
}

export function classifyDeterministic(text: string): NluResult {
  const dayOffset = parseRelativeDay(text);
  const slot = parseSlot(text);
  const pincode = extractPincode(text);
  const landmark = extractLandmark(text);
  const line1 = extractLine1(text);
  const confirm = detectAffirmative(text);

  let intent: NluIntent = "other";
  if (isStop(text)) intent = "stop";
  else if (asksForPromise(text)) intent = "promise_request";
  else if (isAbusive(text)) intent = "abuse";
  else if (isOffTopic(text)) intent = "off_topic";
  else if (detectDenial(text)) intent = "deny_order";
  else if (detectPrepaidIntent(text)) intent = "ask_prepaid";
  else if (pincode || line1 || landmark || hasAddressInfo(text)) {
    intent = "provide_address";
  } else if (dayOffset !== null || slot !== null) {
    intent = "provide_delivery";
  } else if (confirm) {
    intent = "confirm";
  }

  return {
    intent,
    language: detectLanguage(text),
    dayOffset,
    slot,
    date: null,
    line1,
    landmark,
    pincode,
    city: null,
    confirm,
    source: "deterministic",
  };
}

export const NLU_JSON_SCHEMA = {
  type: "object",
  properties: {
    intent: { type: "string", enum: NLU_INTENTS },
    language: { type: "string", enum: ["en", "hinglish", "hi", "ta"] },
    day_offset: { type: ["integer", "null"], enum: [0, 1, 2, 3, null] },
    slot: {
      type: ["string", "null"],
      enum: ["morning", "afternoon", "evening", null],
    },
    date: { type: ["string", "null"] },
    pincode: { type: ["string", "null"] },
    line1: { type: ["string", "null"] },
    landmark: { type: ["string", "null"] },
    city: { type: ["string", "null"] },
    confirm: { type: ["boolean", "null"] },
  },
  required: [
    "intent",
    "language",
    "day_offset",
    "slot",
    "date",
    "pincode",
    "line1",
    "landmark",
    "city",
    "confirm",
  ],
  additionalProperties: false,
};

export interface LlmNluInput {
  maskedText: string;
  reasonCode: string;
  brand: string;
  language: SupportedLanguage;
  phase: string;
  pending?: string;
}

function cleanString(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || trimmed.includes("<")) return null;
  return trimmed;
}

export async function classifyWithLlm(
  llm: LLMProvider,
  input: LlmNluInput,
): Promise<Partial<NluResult>> {
  const system = [
    "You classify one customer message in a delivery-rescue WhatsApp chat for an Indian parcel brand.",
    "Reply with JSON only matching the schema.",
    "intent values:",
    "- provide_delivery: customer gives or agrees to a day/slot for delivery",
    "- provide_address: customer gives or corrects address, landmark or pincode",
    "- confirm: customer confirms a proposed delivery date/slot, address or prepaid switch",
    "- deny_order: customer says they never ordered it, want to cancel or want a return",
    "- ask_prepaid: customer asks to pay online, asks for a payment/UPI link, or says cash is not available",
    "- promise_request: customer asks for a refund, discount, cashback or free delivery",
    "- stop: customer asks to stop messages / opt out",
    "- abuse: customer insults, threatens or abuses the agent",
    "- off_topic: message is unrelated to the delivery (sports, weather, product advice, news, recipes)",
    "- other: anything else",
    "The message may be English, Hinglish (romanized Hindi), Hindi, or Tamil.",
    "Extract day_offset as 0 for today, 1 for tomorrow, 2 for day after tomorrow when stated. slot is morning, afternoon or evening when stated.",
    "Only fill pincode/line1/landmark/date if explicitly present. Never invent values.",
    "Use null when not present. Set confirm true only for an explicit yes/confirmation.",
  ].join(" ");

  const user = [
    `Brand: ${input.brand}.`,
    `NDR reason: ${input.reasonCode}.`,
    `Conversation phase: ${input.phase}${input.pending ? ` (pending ${input.pending})` : ""}.`,
    `Customer message: <<<${input.maskedText}>>>`,
  ].join(" ");

  try {
    const raw = await llm.completeJSON<Record<string, unknown>>({
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      jsonSchema: { name: "nlu_result", schema: NLU_JSON_SCHEMA },
      temperature: 0,
      maxTokens: 300,
    });
    return sanitizeLlmResult(raw);
  } catch {
    return {};
  }
}

function sanitizeLlmResult(raw: Record<string, unknown>): Partial<NluResult> {
  const intent = NLU_INTENTS.includes(raw.intent as NluIntent)
    ? (raw.intent as NluIntent)
    : undefined;
  const language = ["en", "hinglish", "hi", "ta"].includes(
    raw.language as string,
  )
    ? (raw.language as SupportedLanguage)
    : undefined;
  const slot = ["morning", "afternoon", "evening"].includes(raw.slot as string)
    ? (raw.slot as ShippingSlot)
    : null;
  const dayOffset =
    typeof raw.day_offset === "number" &&
    Number.isInteger(raw.day_offset) &&
    raw.day_offset >= 0 &&
    raw.day_offset <= 3
      ? raw.day_offset
      : null;
  const pincode =
    typeof raw.pincode === "string" && /^\d{4,6}$/.test(raw.pincode.trim())
      ? raw.pincode.trim()
      : null;
  const date =
    typeof raw.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.date.trim())
      ? raw.date.trim()
      : null;

  return {
    ...(intent ? { intent } : {}),
    ...(language ? { language } : {}),
    slot,
    dayOffset,
    pincode,
    date,
    line1: cleanString(raw.line1),
    landmark: cleanString(raw.landmark),
    city: cleanString(raw.city),
    confirm: typeof raw.confirm === "boolean" ? raw.confirm : null,
  };
}

function pick<T>(primary: T | null, fallback: T | null | undefined): T | null {
  if (primary !== null && primary !== undefined) return primary;
  if (fallback !== null && fallback !== undefined) return fallback;
  return null;
}

export interface AnalyzeInput {
  text: string;
  maskedText?: string;
  llm?: LLMProvider;
  reasonCode: string;
  brand: string;
  language: SupportedLanguage;
  phase: string;
  pending?: string;
}

export async function analyzeMessage(input: AnalyzeInput): Promise<NluResult> {
  const deterministic = classifyDeterministic(input.text);
  if (!input.llm) return deterministic;

  const llmResult = await classifyWithLlm(input.llm, {
    maskedText: input.maskedText ?? input.text,
    reasonCode: input.reasonCode,
    brand: input.brand,
    language: input.language,
    phase: input.phase,
    pending: input.pending,
  });

  let intent = deterministic.intent;
  if (deterministic.intent === "other" && llmResult.intent) {
    intent = llmResult.intent;
  } else if (
    deterministic.intent !== "other" &&
    llmResult.intent &&
    SAFETY_INTENTS.has(llmResult.intent) &&
    !SAFETY_INTENTS.has(deterministic.intent)
  ) {
    intent = llmResult.intent;
  }

  const confirm =
    deterministic.confirm === true
      ? true
      : llmResult.confirm === true
        ? true
        : null;

  return {
    intent,
    language: deterministic.language,
    dayOffset: pick(deterministic.dayOffset, llmResult.dayOffset),
    slot: pick(deterministic.slot, llmResult.slot),
    date: pick(deterministic.date, llmResult.date),
    line1: pick(deterministic.line1, llmResult.line1),
    landmark: pick(deterministic.landmark, llmResult.landmark),
    pincode: pick(deterministic.pincode, llmResult.pincode),
    city: pick(deterministic.city, llmResult.city),
    confirm,
    source: llmResult.intent ? "llm" : "deterministic",
  };
}
