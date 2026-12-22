import { errorResponse, jsonError, parseBody } from "@/lib/api";
import { startConversationForAwb } from "@/lib/agent/service";

export async function POST(request: Request) {
  if (process.env.EVAL_ENABLED !== "true") {
    return jsonError(404, "NOT_FOUND", "Not found");
  }

  const body = await parseBody(request);
  if (!body) {
    return jsonError(400, "BAD_REQUEST", "JSON body required");
  }

  const awb = typeof body.awb === "string" ? body.awb.trim() : "";
  const tmsApiKey =
    typeof body.tms_api_key === "string" ? body.tms_api_key.trim() : "";
  if (!awb || !tmsApiKey) {
    return jsonError(400, "BAD_REQUEST", "awb and tms_api_key are required");
  }

  try {
    const result = await startConversationForAwb({
      awb,
      tmsApiKey,
    });
    return Response.json({
      conversation_id: result.conversationId,
      messages: result.messages.map((text) => ({ text })),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
