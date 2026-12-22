import { errorResponse, jsonError, parseBody } from "@/lib/api";
import { handleCustomerMessage } from "@/lib/agent/service";

export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;
  const body = await parseBody(request);
  if (!body) {
    return jsonError(400, "BAD_REQUEST", "JSON body required");
  }

  const text = typeof body.text === "string" ? body.text : "";
  if (!text.trim()) {
    return jsonError(400, "BAD_REQUEST", "text is required");
  }

  try {
    const result = await handleCustomerMessage({
      conversationId: token,
      text,
    });
    return Response.json({
      messages: result.messages.map((reply) => ({ text: reply })),
      state: result.state,
      outcome: result.outcome,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
