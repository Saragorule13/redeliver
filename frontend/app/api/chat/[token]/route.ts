import { errorResponse, jsonError } from "@/lib/api";
import { getConversationView } from "@/lib/agent/service";

export async function GET(
  _request: Request,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;

  try {
    const view = await getConversationView(token);
    if (!view) {
      return jsonError(404, "CONVERSATION_NOT_FOUND", "Conversation not found");
    }
    return Response.json(view);
  } catch (error) {
    return errorResponse(error);
  }
}
