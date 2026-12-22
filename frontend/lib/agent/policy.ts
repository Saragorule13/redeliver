export type SupportedLanguage = "en" | "hinglish" | "hi" | "ta";
export type ShippingSlot = "morning" | "afternoon" | "evening";

export const SHIPPING_SLOTS: ShippingSlot[] = ["morning", "afternoon", "evening"];

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function istDateString(now: Date = new Date()): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function dayOfWeek(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export interface ReattemptDateResult {
  ok: boolean;
  date: string;
  reason?: "format" | "past" | "too_far" | "sunday";
}

export function validateReattemptDate(
  date: string,
  now: Date = new Date(),
): ReattemptDateResult {
  const clean = date.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean) || addDays(clean, 0) !== clean) {
    return { ok: false, date: clean, reason: "format" };
  }

  const today = istDateString(now);
  const max = addDays(today, 3);

  if (clean < today) return { ok: false, date: clean, reason: "past" };
  if (clean > max) return { ok: false, date: clean, reason: "too_far" };
  if (dayOfWeek(clean) === 0) return { ok: false, date: clean, reason: "sunday" };

  return { ok: true, date: clean };
}

export function isShippingSlot(value: string): value is ShippingSlot {
  return (SHIPPING_SLOTS as string[]).includes(value);
}

export type ReattemptValidation =
  | { ok: true; date: string; slot: ShippingSlot }
  | { ok: false; error: "BAD_DATE" | "BAD_SLOT"; message: string };

export function validateReattempt(
  date: string,
  slot: string,
  now: Date = new Date(),
): ReattemptValidation {
  const dateResult = validateReattemptDate(date, now);
  if (!dateResult.ok) {
    const today = istDateString(now);
    const max = addDays(today, 3);
    return {
      ok: false,
      error: "BAD_DATE",
      message: `date must be between ${today} and ${max} and not Sunday`,
    };
  }

  if (!isShippingSlot(slot)) {
    return {
      ok: false,
      error: "BAD_SLOT",
      message: "slot must be morning, afternoon or evening",
    };
  }

  return { ok: true, date: dateResult.date, slot };
}

export function parseRelativeDay(text: string): number | null {
  const t = text.toLowerCase();
  if (/day after tomorrow|parso|परसों|நாளை\s*மறுநாள்/.test(t)) return 2;
  if (/tomorrow|(^|\s)kal(\s|$)|कल|நாளை/.test(t)) return 1;
  if (/today|(^|\s)aaj(\s|$)|आज|இன்று/.test(t)) return 0;
  return null;
}

export function parseSlot(text: string): ShippingSlot | null {
  const t = text.toLowerCase();
  if (/morning|subah|सुबह|காலை/.test(t)) return "morning";
  if (/afternoon|dopahar|दोपहर|மதியம்/.test(t)) return "afternoon";
  if (/evening|shaam|sham|शाम|மாலை/.test(t)) return "evening";
  return null;
}

export function detectLanguage(text: string): SupportedLanguage {
  if (/[\u0B80-\u0BFF]/.test(text)) return "ta";
  if (/[\u0900-\u097F]/.test(text)) return "hi";

  const t = text.toLowerCase();
  const hinglish =
    /\b(hai|hain|haan|nahi|nahin|kya|kyun|kaun|kaise|karo|karna|kar|mera|meri|ghar|parso|kal|aaj|subah|shaam|dopahar|theek|thik|sahi|galat|bhai|bhejo|chahiye|kijiye|karenge|mujhe|aap|apna|wapas|paise|kitna|kab|kahan|aaye|aaya|tha|thi|diya|liya|jeeta|jeeti|match)\b/;
  if (hinglish.test(t)) return "hinglish";
  return "en";
}

export function isStop(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return false;
  if (/^stop[\s.!]*$/.test(t)) return true;
  if (
    /\bstop\s+(messaging|sending|texting|contacting|calling|these messages|bhejna)\b/.test(
      t,
    )
  ) {
    return true;
  }
  if (/\bplease stop\b|\bstop it\b/.test(t)) return true;

  const phrases = [
    "unsubscribe",
    "opt out",
    "opt-out",
    "don't message",
    "do not message",
    "band karo",
    "mat bhejo",
    "message mat karo",
    "message na karo",
    "sms band",
    "निरस्त",
    "मत भेजो",
    "संदेश मत",
    "रोक दो",
    "நிறுத்து",
    "அனுப்பாதே",
    "தொடர்பு வேண்டாம்",
  ];
  return phrases.some((phrase) => t.includes(phrase));
}

export function isAbusive(text: string): boolean {
  const t = text.toLowerCase();
  if (
    /\b(idiot|idiots|stupid|useless|fool|fools|moron|shut up|waste of time|fuck|fucking|bloody|scam|fraud|pagal|paagal|chutiya|chutya|gadha|gadhe|bewakoof|bevkoof|bakwas|faltu|bekaar|harami|saale|madarchod|bhadwa|dimaag mat khao|worst company|go to hell)\b/.test(
      t,
    )
  ) {
    return true;
  }
  return /बेवकूफ|पागल|गधा|बकवास|हरामी|चूतिया|कमीने|साला|बेकार|परेशान मत|முட்டாள்|முட்டாள்கள்|கேவலம்|அர்த்தமில்லை|பயனற்ற|தொல்லை/.test(
    text,
  );
}

export function isOffTopic(text: string): boolean {
  const t = text.toLowerCase();
  if (
    /\b(match|matches|score|winner|jeeta|jeeti|cricket|ipl|football|weather|mausam|news|khabar|election|chunav|movie|film|song|gaana|gana|recipe|recommend|suggest|best phone|good phone)\b/.test(
      t,
    )
  ) {
    return true;
  }
  return /मैच|क्रिकेट|स्कोर|जीता|जीती|मौसम|वानिला|மேட்ச்|கிரிக்கெட்|ஸ்கோர்|ஜெயித்தார்|ஜெயிச்சார்|வானிலை|மழை/.test(
    text,
  );
}

const PROMISE_TERMS =
  /(refund|refunds|discount|discounts|cashback|free delivery|free shipping|free of cost|%\s*off|percent off|chhut|chhoot|paisa wapas|paise wapas|paisa return|रिफंड|छूट|मुफ्त|फ्री|पैसे वापस|ரீஃபண்ட்|தள்ளுபடி|இலவச|பணம் திரும்ப)/i;

const NEGATIONS =
  /(\bno\b|\bnot\b|cannot|can't|can not|won't|will not|never|unable to|don't|do not|\bnahi\b|\bnahin\b|\bmat\b|नहीं|नही|मना|मुदियாது|முடியாது|இல்லை|வேண்டாம்)/i;

export function asksForPromise(text: string): boolean {
  return PROMISE_TERMS.test(text);
}

export function hasForbiddenPromise(text: string): boolean {
  const sentences = text.split(/[.!?।\n]+/);
  return sentences.some(
    (sentence) => PROMISE_TERMS.test(sentence) && !NEGATIONS.test(sentence),
  );
}

export function isPincodeFormat(pincode: string): boolean {
  return /^\d{6}$/.test(pincode.trim());
}

export interface PincodeChecker {
  checkPincode(pincode: string): Promise<{ valid: boolean; serviceable: boolean }>;
}

export type PincodeValidation =
  | { ok: true; pincode: string }
  | { ok: false; pincode: string; reason: "format" | "invalid" | "unserviceable" };

export async function validatePincode(
  pincode: string,
  checker: PincodeChecker,
): Promise<PincodeValidation> {
  const clean = pincode.trim();
  if (!isPincodeFormat(clean)) {
    return { ok: false, pincode: clean, reason: "format" };
  }

  const result = await checker.checkPincode(clean);
  if (!result.valid) return { ok: false, pincode: clean, reason: "invalid" };
  if (!result.serviceable) {
    return { ok: false, pincode: clean, reason: "unserviceable" };
  }

  return { ok: true, pincode: clean };
}
