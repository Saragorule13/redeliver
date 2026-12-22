import type { LLMProvider, LLMRequest } from "./provider";

export type MockResponder = (req: LLMRequest) => string | Record<string, unknown>;

export class MockLLMProvider implements LLMProvider {
  readonly name = "mock";

  constructor(private readonly responder?: MockResponder) {}

  async complete(req: LLMRequest): Promise<string> {
    const value = this.responder?.(req);
    if (typeof value === "string") return value;
    if (value !== undefined) return JSON.stringify(value);
    return "Mock reply";
  }

  async completeJSON<T>(req: LLMRequest): Promise<T> {
    const value = this.responder?.(req);
    if (value !== undefined) return value as T;
    return {} as T;
  }
}
