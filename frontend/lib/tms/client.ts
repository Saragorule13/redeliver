import { createHash } from "node:crypto";
import { TmsError, TmsValidationError } from "./errors";
import { getSharedRateLimiter, type RateLimiter } from "./rate-limit";
import type {
  AddressPayload,
  NdrEvent,
  NdrListResponse,
  PincodeResult,
  ReattemptPayload,
  Shipment,
  TmsWriteAction,
  WriteOpRecord,
  WriteOpStore,
} from "./types";
import { createPgWriteOpStore } from "./write-store";

export * from "./types";
export { TmsError, TmsValidationError } from "./errors";
export {
  getSharedRateLimiter,
  resetSharedRateLimiters,
  TokenBucketRateLimiter,
  type RateLimiter,
} from "./rate-limit";

const DEFAULT_BASE_URL = "https://d2fx6o52qv8n2b.cloudfront.net";
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_REQUESTS_PER_MINUTE = 28;

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

const ACTION_PATHS: Record<TmsWriteAction, string> = {
  reattempt: "reattempt",
  address: "address",
  prepaid: "payment-mode",
  rto: "rto",
  "opt-out": "opt-out",
};

export interface TmsClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  writeStore?: WriteOpStore;
  rateLimiter?: RateLimiter;
  requestsPerMinute?: number;
  maxRetries?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

interface RawResponse {
  status: number;
  ok: boolean;
  body: unknown;
  headers: Headers;
}

interface RawRequestInit {
  body?: unknown;
  headers?: Record<string, string>;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((key) => obj[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(obj[key])}`)
    .join(",")}}`;
}

export function idempotencyKeyFor(
  awb: string,
  action: TmsWriteAction,
  payload: Record<string, unknown>,
): string {
  return `dlv-${sha256(`${awb}|${action}|${canonicalJson(payload)}`)}`;
}

function payloadHashFor(payload: Record<string, unknown>): string {
  return sha256(canonicalJson(payload));
}

function extractError(body: unknown): { code?: string; message?: string } {
  if (!body || typeof body !== "object") return {};
  const obj = body as Record<string, unknown>;
  const inner = (obj.error && typeof obj.error === "object" ? obj.error : obj) as Record<
    string,
    unknown
  >;
  return {
    code: typeof inner.code === "string" ? inner.code : undefined,
    message: typeof inner.message === "string" ? inner.message : undefined,
  };
}

function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return null;
}

function backoffMs(attempt: number): number {
  return Math.min(30_000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250);
}

function storedError(record: WriteOpRecord): Error {
  const stored = record.response as
    | { error?: { code?: string; message?: string; status?: number } }
    | null;
  const info = stored?.error;
  if (info?.code && info?.status === 422) {
    return new TmsValidationError(info.code, info.message ?? "Write failed", 422, stored);
  }
  return new TmsError(
    info?.message ?? "Write previously failed",
    info?.status,
    stored ?? undefined,
  );
}

function actionApplied(
  shipment: Shipment,
  action: TmsWriteAction,
  payload: Record<string, unknown>,
): boolean {
  switch (action) {
    case "reattempt":
      return (
        shipment.next_attempt?.date === payload.date &&
        shipment.next_attempt?.slot === payload.slot
      );
    case "address":
      return (
        shipment.address?.line1?.trim() === String(payload.line1 ?? "").trim() &&
        shipment.address?.pincode?.trim() === String(payload.pincode ?? "").trim()
      );
    case "prepaid":
      return shipment.payment_mode?.toUpperCase() === "PREPAID";
    case "rto":
      return shipment.status?.toUpperCase().includes("RTO") ?? false;
    case "opt-out":
      return shipment.opted_out === true;
  }
}

export class TmsClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly limiter: RateLimiter;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private store: WriteOpStore | null;

  constructor(options: TmsClientOptions) {
    this.baseUrl = (options.baseUrl ?? process.env.TMS_BASE_URL ?? DEFAULT_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.limiter =
      options.rateLimiter ??
      getSharedRateLimiter(
        options.apiKey,
        options.requestsPerMinute ?? DEFAULT_REQUESTS_PER_MINUTE,
      );
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.sleep =
      options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.store = options.writeStore ?? null;
  }

  private getStore(): WriteOpStore {
    if (!this.store) {
      this.store = createPgWriteOpStore();
    }
    return this.store;
  }

  async listNdr(params: {
    status?: "open" | "closed";
    page?: number;
    perPage?: number;
    awb?: string;
  } = {}): Promise<NdrListResponse> {
    const search = new URLSearchParams();
    if (params.status) search.set("status", params.status);
    if (params.page !== undefined) search.set("page", String(params.page));
    if (params.perPage !== undefined) search.set("per_page", String(params.perPage));
    if (params.awb) search.set("awb", params.awb);
    const qs = search.toString();
    return this.json<NdrListResponse>("GET", `/v1/ndr${qs ? `?${qs}` : ""}`);
  }

  async listAllNdr(params: {
    status?: "open" | "closed";
    perPage?: number;
  } = {}): Promise<NdrEvent[]> {
    const events: NdrEvent[] = [];
    let page: number | null = 1;

    while (page !== null) {
      const res = await this.listNdr({
        status: params.status,
        page,
        perPage: params.perPage ?? 50,
      });
      events.push(...res.data);
      page = res.next_page;
    }

    return events;
  }

  async getNdrByAwb(awb: string): Promise<NdrEvent | null> {
    const res = await this.listNdr({ awb, perPage: 1 });
    return res.data[0] ?? null;
  }

  async getShipment(awb: string): Promise<Shipment> {
    return this.json<Shipment>(
      "GET",
      `/v1/shipments/${encodeURIComponent(awb)}`,
    );
  }

  async checkPincode(pincode: string): Promise<PincodeResult> {
    return this.json<PincodeResult>(
      "GET",
      `/v1/pincodes/${encodeURIComponent(pincode)}`,
    );
  }

  scheduleReattempt(awb: string, payload: ReattemptPayload): Promise<Shipment> {
    return this.writeAction<Shipment>(awb, "reattempt", {
      date: payload.date,
      slot: payload.slot,
      ...(payload.note !== undefined ? { note: payload.note } : {}),
    });
  }

  updateAddress(awb: string, payload: AddressPayload): Promise<Shipment> {
    return this.writeAction<Shipment>(awb, "address", {
      line1: payload.line1,
      landmark: payload.landmark,
      city: payload.city,
      pincode: payload.pincode,
    });
  }

  switchToPrepaid(awb: string): Promise<Shipment> {
    return this.writeAction<Shipment>(awb, "prepaid", { mode: "prepaid" });
  }

  confirmRto(awb: string, reason: string): Promise<Shipment> {
    return this.writeAction<Shipment>(awb, "rto", { reason });
  }

  optOut(awb: string): Promise<Shipment> {
    return this.writeAction<Shipment>(awb, "opt-out", {});
  }

  async writeAction<T = Shipment>(
    awb: string,
    action: TmsWriteAction,
    payload: Record<string, unknown>,
  ): Promise<T> {
    const payloadHash = payloadHashFor(payload);
    const key = idempotencyKeyFor(awb, action, payload);
    const store = this.getStore();
    const { record, created } = await store.claim({
      idempotency_key: key,
      awb,
      action,
      payload_hash: payloadHash,
    });

    if (!created) {
      if (record.status === "done") {
        return record.response as T;
      }
      if (record.status === "failed") {
        throw storedError(record);
      }
    }

    try {
      const res = await this.rawRequest(
        "POST",
        `/v1/shipments/${encodeURIComponent(awb)}/${ACTION_PATHS[action]}`,
        {
          body: payload,
          headers: { "Idempotency-Key": key },
        },
      );

      if (res.ok) {
        await store.markDone(key, res.body);
        return res.body as T;
      }

      if (res.status === 409) {
        const reconciled = await this.reconcile(awb).catch(() => null);
        const result = reconciled ?? res.body;
        await store.markDone(key, result);
        return result as T;
      }

      if (res.status === 422) {
        const info = extractError(res.body);
        const error = new TmsValidationError(
          info.code ?? "VALIDATION_ERROR",
          info.message ?? "TMS rejected the write",
          422,
          res.body,
        );
        await store.markFailed(key, {
          error: { code: error.code, message: error.message, status: 422 },
        });
        throw error;
      }

      if (res.status >= 400 && res.status < 500) {
        const info = extractError(res.body);
        const error = new TmsError(
          info.message ?? `TMS HTTP ${res.status}`,
          res.status,
          res.body,
        );
        await store.markFailed(key, {
          error: {
            code: info.code ?? "HTTP_ERROR",
            message: error.message,
            status: res.status,
          },
        });
        throw error;
      }

      throw new TmsError(
        `TMS write ${action} failed with HTTP ${res.status}`,
        res.status,
        res.body,
      );
    } catch (error) {
      if (
        error instanceof TmsError &&
        error.status !== undefined &&
        error.status < 500
      ) {
        throw error;
      }

      const reconciled = await this.reconcileIfApplied(awb, action, payload).catch(
        () => null,
      );
      if (reconciled) {
        await store.markDone(key, reconciled);
        return reconciled as T;
      }

      throw error instanceof Error ? error : new TmsError(String(error));
    }
  }

  private async reconcile(awb: string): Promise<Shipment> {
    return this.getShipment(awb);
  }

  private async reconcileIfApplied(
    awb: string,
    action: TmsWriteAction,
    payload: Record<string, unknown>,
  ): Promise<Shipment | null> {
    const shipment = await this.getShipment(awb);
    return actionApplied(shipment, action, payload) ? shipment : null;
  }

  private async json<T>(
    method: "GET" | "POST",
    path: string,
    init: RawRequestInit = {},
  ): Promise<T> {
    const res = await this.rawRequest(method, path, init);
    if (!res.ok) {
      const info = extractError(res.body);
      throw new TmsError(
        info.message ?? `TMS HTTP ${res.status}`,
        res.status,
        res.body,
      );
    }
    return res.body as T;
  }

  private async rawRequest(
    method: "GET" | "POST",
    path: string,
    init: RawRequestInit = {},
  ): Promise<RawResponse> {
    const url = `${this.baseUrl}${path}`;
    let lastError: unknown;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      await this.limiter.acquire();

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: "application/json",
          ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(init.headers ?? {}),
        };

        const res = await this.fetchImpl(url, {
          method,
          headers,
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
          signal: controller.signal,
        });

        const text = await res.text();
        let body: unknown = text;
        if (text) {
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
        }

        if (RETRYABLE_STATUS.has(res.status) && attempt < this.maxRetries) {
          const waitMs =
            retryAfterMs(res.headers.get("retry-after")) ?? backoffMs(attempt);
          if (res.status === 429 || res.headers.get("retry-after")) {
            this.limiter.penalize(waitMs);
          }
          await this.sleep(waitMs);
          continue;
        }

        return {
          status: res.status,
          ok: res.ok,
          body,
          headers: res.headers,
        };
      } catch (error) {
        lastError = error;
        if (attempt >= this.maxRetries) break;
        await this.sleep(backoffMs(attempt));
      } finally {
        clearTimeout(timer);
      }
    }

    throw new TmsError(
      `TMS request ${method} ${path} failed: ${
        lastError instanceof Error ? lastError.message : String(lastError)
      }`,
    );
  }
}
