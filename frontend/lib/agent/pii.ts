export interface PiiContext {
  name?: string;
  phone?: string;
  addressLine1?: string;
  addressLine2?: string;
  landmark?: string;
  pincode?: string;
}

export const PII_TOKENS = {
  name: "<NAME>",
  phone: "<PHONE>",
  address: "<ADDRESS>",
  pincode: "<PINCODE>",
  email: "<EMAIL>",
} as const;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceLiteral(
  text: string,
  needle: string | undefined,
  token: string,
): string {
  if (!needle) return text;
  const trimmed = needle.trim();
  if (!trimmed) return text;
  return text.replace(new RegExp(escapeRegExp(trimmed), "gi"), token);
}

export function maskText(text: string, ctx: PiiContext = {}): string {
  let masked = text;

  masked = masked.replace(
    /(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g,
    PII_TOKENS.phone,
  );
  masked = masked.replace(
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
    PII_TOKENS.email,
  );

  masked = replaceLiteral(masked, ctx.phone, PII_TOKENS.phone);

  if (ctx.name) {
    masked = replaceLiteral(masked, ctx.name, PII_TOKENS.name);
    for (const part of ctx.name.split(/\s+/)) {
      if (part.length >= 3) {
        masked = replaceLiteral(masked, part, PII_TOKENS.name);
      }
    }
  }

  masked = replaceLiteral(masked, ctx.addressLine1, PII_TOKENS.address);
  masked = replaceLiteral(masked, ctx.addressLine2, PII_TOKENS.address);
  masked = replaceLiteral(masked, ctx.landmark, PII_TOKENS.address);
  masked = masked.replace(
    /(pincode|pin code|pin)\s*[:#-]?\s*\d{6}/gi,
    (_match, label: string) => `${label} ${PII_TOKENS.pincode}`,
  );
  masked = replaceLiteral(masked, ctx.pincode, PII_TOKENS.pincode);

  return masked;
}

export function unmaskText(text: string, ctx: PiiContext = {}): string {
  let unmasked = text;
  if (ctx.name) unmasked = unmasked.replaceAll(PII_TOKENS.name, ctx.name);
  if (ctx.phone) unmasked = unmasked.replaceAll(PII_TOKENS.phone, ctx.phone);
  if (ctx.addressLine1 || ctx.addressLine2 || ctx.landmark) {
    unmasked = unmasked.replaceAll(
      PII_TOKENS.address,
      ctx.addressLine1 ?? ctx.addressLine2 ?? ctx.landmark ?? "",
    );
  }
  if (ctx.pincode) {
    unmasked = unmasked.replaceAll(PII_TOKENS.pincode, ctx.pincode);
  }
  return unmasked;
}

const SENSITIVE_KEYS = new Set([
  "phone",
  "name",
  "recipient_name",
  "line1",
  "line2",
  "address",
  "address_line1",
  "address_line2",
  "pincode",
  "api_key",
  "tms_api_key",
  "authorization",
  "password",
]);

export function redactForLogs(value: unknown): unknown {
  if (typeof value === "string") return maskText(value);
  if (Array.isArray(value)) return value.map(redactForLogs);
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      result[key] = SENSITIVE_KEYS.has(key.toLowerCase())
        ? "[REDACTED]"
        : redactForLogs(inner);
    }
    return result;
  }
  return value;
}
