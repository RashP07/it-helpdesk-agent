import { z } from "zod";
import { getCurrentUser } from "@/lib/auth/current-user";
import { runAgent } from "@/lib/agent/agent";
import { classify, failureMessage } from "@/lib/llm";
import { checkChatLimit } from "@/lib/rate-limit";
import {
  getConversation,
  modelHistory,
  saveAgentTurn,
  saveUserMessage,
  startConversation,
  type SavedStep,
} from "@/lib/chat/conversations";

const Body = z.object({
  conversationId: z.string().min(1).optional(),
  message: z.string().trim().min(1).max(2000),
});

/** Events sent to the browser, one JSON object per line, as the agent works. */
export type ChatEvent =
  | { type: "conversation"; id: string }
  | { type: "step"; step: SavedStep }
  | { type: "reply"; text: string }
  /** The reply has been saved, so it can be rated. */
  | { type: "saved"; id: string }
  | { type: "limit"; remaining: number }
  | { type: "error"; message: string };

const DB_DOWN = "The helpdesk can't reach its database right now. Please try again in a minute.";

export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Message must be 1–2000 characters." }, { status: 400 });
  const { message } = parsed.data;

  // Everything before the stream starts reads or writes the database. If that's down, say so
  // clearly instead of a blank 500. (The rate limit fails closed: no database, no AI calls.)
  let user, id: string, history, limit;
  try {
    // Who is asking comes from the session cookie only.
    user = await getCurrentUser();
    if (!user) return Response.json({ error: "Not signed in." }, { status: 401 });

    let conversationId = parsed.data.conversationId;
    if (conversationId && !(await getConversation(user, conversationId))) {
      return Response.json({ error: "Conversation not found." }, { status: 404 });
    }

    limit = await checkChatLimit(user);
    if (!limit.ok) {
      return Response.json({ error: limit.message }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });
    }

    conversationId ??= (await startConversation(user, message)).id;
    await saveUserMessage(user, conversationId, message);
    history = await modelHistory(user, conversationId);
    id = conversationId;
  } catch (err) {
    console.error("[chat] database error before the agent ran:", err instanceof Error ? err.message : err);
    return Response.json({ error: DB_DOWN }, { status: 503 });
  }

  const agentUser = user;
  const remaining = limit.remaining;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: ChatEvent) => controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
      send({ type: "conversation", id });
      try {
        const result = await runAgent(agentUser, history, {
          conversationId: id,
          onStep: (s) => send({ type: "step", step: { tool: s.tool, outcome: s.result.outcome, message: s.result.message } }),
        });
        // Show the reply first: if saving it fails, the person still sees what happened.
        send({ type: "reply", text: result.reply });
        try {
          send({ type: "saved", id: await saveAgentTurn(agentUser, id, result.steps, result.reply) });
        } catch (err) {
          console.error("[chat] couldn't save the reply:", err instanceof Error ? err.message : err);
          send({ type: "error", message: "This reply couldn't be saved to your chat history, but anything listed above did happen." });
        }
        if (remaining <= 3) send({ type: "limit", remaining });
      } catch (err) {
        const e = classify(err);
        // Log the kind and status only: never the request, which holds the conversation.
        console.error(`[chat] ${e.message}`);
        send({ type: "error", message: failureMessage(e.kind) });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}
