import { MockLLMProvider } from "./mock";
import { OpenAICompatibleProvider } from "./openai";
import type { LLMProvider } from "./provider";

export * from "./provider";
export { MockLLMProvider, type MockResponder } from "./mock";
export { OpenAICompatibleProvider, type OpenAICompatibleConfig } from "./openai";

const SIE_DEFAULT_BASE_URL = "https://api.superlinked.com/v1";
const SIE_DEFAULT_MODEL = "Qwen/Qwen3.5-4B";
const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

export function createLLMProvider(
  env: Record<string, string | undefined> = process.env,
): LLMProvider {
  const provider = (env.LLM_PROVIDER ?? "mock").toLowerCase();
  const apiKey = env.LLM_API_KEY;
  if (env.MOCK_LLM === "1" || provider === "mock" || !apiKey) {
    return new MockLLMProvider();
  }

  const isSie = provider === "sie" || provider === "superlinked";
  const baseUrl =
    env.LLM_BASE_URL ?? (isSie ? SIE_DEFAULT_BASE_URL : OPENAI_DEFAULT_BASE_URL);
  const model = env.LLM_MODEL ?? (isSie ? SIE_DEFAULT_MODEL : "");
  if (!model) {
    throw new Error("LLM_MODEL is required when LLM_PROVIDER is not mock");
  }

  const timeoutMs = env.LLM_TIMEOUT_MS
    ? Number(env.LLM_TIMEOUT_MS)
    : isSie
      ? 600_000
      : 60_000;
  const maxRetries = env.LLM_MAX_RETRIES
    ? Number(env.LLM_MAX_RETRIES)
    : isSie
      ? 10
      : 3;

  return new OpenAICompatibleProvider({
    baseUrl,
    apiKey,
    model,
    timeoutMs,
    maxRetries,
  });
}
