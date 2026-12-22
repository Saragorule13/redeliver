import { ServiceError } from "./agent/service";
import { maskText } from "./agent/pii";

export function jsonError(
  status: number,
  code: string,
  message: string,
): Response {
  return Response.json({ error: { code, message } }, { status });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof ServiceError) {
    return jsonError(error.status, error.code, error.message);
  }
  const message = error instanceof Error ? error.message : "Unexpected error";
  console.error(`[api] ${maskText(message)}`);
  return jsonError(500, "INTERNAL_ERROR", message);
}

export async function parseBody(
  request: Request,
): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return null;
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}
