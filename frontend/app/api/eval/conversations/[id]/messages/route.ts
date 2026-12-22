import { errorResponse, jsonError, parseBody } from "@/lib/api";
import { handleCustomerMessage } from "@/lib/agent/service";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (process.env.EVAL_ENABLED !== "true") {
    return jsonError(404, "NOT_FOUND", "Not found");
  }

  const { id } = await context.params;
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
      conversationId: id,
      text,
    });
    return Response.json({
      messages: result.messages.map((reply) => ({ text: reply })),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
