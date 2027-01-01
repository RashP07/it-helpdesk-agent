import { z } from "zod";
import { getCurrentUser } from "@/lib/auth/current-user";
import { runAgent } from "@/lib/agent/agent";
import { classify, failureMessage } from "@/lib/llm";
import { checkChatLimit } from "@/lib/rate-limit";
import { runTool } from "@/lib/agent/run-tool";
import { ANSWERS, BUTTON_WORDS, type FixView } from "@/lib/fix-words";
import { openFix } from "@/lib/fixes";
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
/** A button under a check ("That fixed it"). Goes through the same gate as the agent's tools, but no AI is used. */
const Pressed = z.object({ conversationId: z.string().min(1), check: z.number().int().min(1).max(50), answer: z.enum(ANSWERS) });

/** Events sent to the browser, one JSON object per line, as the agent works. */
export type ChatEvent =
  | { type: "conversation"; id: string }
  | { type: "step"; step: SavedStep }
  | { type: "reply"; text: string }
  /** The check they're on now, for the buttons. Null: none. */
  | { type: "fix"; fix: FixView | null }
  /** The reply has been saved, so it can be rated. */
  | { type: "saved"; id: string }
  | { type: "limit"; remaining: number }
  | { type: "error"; message: string };

const DB_DOWN = "The helpdesk can't reach its database right now. Please try again in a minute.";

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const pressed = Pressed.safeParse(body);
  if (pressed.success) return answerCheck(pressed.data);
  const parsed = Body.safeParse(body);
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
        // Buttons are extra: without them, the person can still type how it went.
        send({ type: "fix", fix: await openFix({ user: agentUser, conversationId: id }).catch(() => null) });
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

/** What the chat gets back after a button. */
export type CheckAnswered = { reply: string; fix: FixView | null; step: SavedStep | null; savedId: string | null };

async function answerCheck({ conversationId, check, answer }: z.infer<typeof Pressed>) {
  try {
    const user = await getCurrentUser();
    if (!user) return Response.json({ error: "Not signed in." }, { status: 401 });
    if (!(await getConversation(user, conversationId))) return Response.json({ error: "Conversation not found." }, { status: 404 });
    const result = await runTool("answer_fix_step", { check, answer }, { user, by: { conversationId } });
    const reply = [result.message, result.show].filter(Boolean).join("\n\n");
    const fix = await openFix({ user, conversationId });
    // Already answered, in another tab or by typing. Nothing is saved; the chat shows where they are.
    if (result.outcome !== "SUCCESS") return Response.json({ reply, fix, step: null, savedId: null } satisfies CheckAnswered);
    await saveUserMessage(user, conversationId, BUTTON_WORDS[answer], true);
    const savedId = await saveAgentTurn(user, conversationId, [{ tool: "answer_fix_step", input: {}, result }], reply, true);
    return Response.json({ reply, fix, step: { tool: "answer_fix_step", outcome: result.outcome, message: result.message }, savedId } satisfies CheckAnswered);
  } catch (err) {
    console.error("[chat] couldn't save a button press:", err instanceof Error ? err.message : err);
    return Response.json({ error: DB_DOWN }, { status: 503 });
  }
}
