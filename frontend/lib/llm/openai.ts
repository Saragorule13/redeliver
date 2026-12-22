import { parseJsonContent, type LLMProvider, type LLMRequest } from "./provider";

export interface OpenAICompatibleConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  maxRetries?: number;
}

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const MAX_BACKOFF_MS = 30_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return null;
}

export class OpenAICompatibleProvider implements LLMProvider {
  readonly name: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(config: OpenAICompatibleConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.apiKey = config.apiKey;
    this.model = config.model;
    this.timeoutMs = config.timeoutMs ?? 60_000;
    this.maxRetries = config.maxRetries ?? 3;
    this.name = `openai-compatible:${config.model}`;
  }

  async complete(req: LLMRequest): Promise<string> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: req.messages,
    };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.maxTokens !== undefined) body.max_tokens = req.maxTokens;
    if (req.jsonSchema) {
      body.response_format = {
        type: "json_schema",
        json_schema: {
          name: req.jsonSchema.name,
          schema: req.jsonSchema.schema,
          strict: true,
        },
      };
    }

    const payload = (await this.requestWithRetry(body)) as {
      choices?: { message?: { content?: unknown } }[];
    };
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
      throw new Error("LLM response missing choices[0].message.content");
    }
    return content;
  }

  async completeJSON<T>(req: LLMRequest): Promise<T> {
    const text = await this.complete(req);
    return parseJsonContent<T>(text);
  }

  private async requestWithRetry(body: Record<string, unknown>): Promise<unknown> {
    const url = `${this.baseUrl}/chat/completions`;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (res.ok) {
          return await res.json();
        }

        const errorText = await res.text().catch(() => "");
        if (!RETRYABLE_STATUS.has(res.status) || attempt === this.maxRetries) {
          throw new Error(`LLM HTTP ${res.status}: ${errorText.slice(0, 300)}`);
        }

        lastError = new Error(`LLM HTTP ${res.status}: ${errorText.slice(0, 300)}`);
        const waitMs =
          retryAfterMs(res.headers.get("retry-after")) ??
          Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt) + Math.floor(Math.random() * 250);
        await sleep(waitMs);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        lastError = err;
        if (attempt === this.maxRetries) throw err;
        const waitMs = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt) + Math.floor(Math.random() * 250);
        await sleep(waitMs);
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError ?? new Error("LLM request failed");
  }
}
