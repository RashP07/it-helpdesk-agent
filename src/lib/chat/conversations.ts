import "server-only";
import { dbFor } from "@/lib/db";
import type { CurrentUser } from "@/lib/auth/load-user";
import type { ChatMessage, ToolStep } from "@/lib/agent/agent";
import type { AuditOutcome } from "@/lib/domain";

/** How much past conversation the model sees each turn (keeps cost and context bounded). */
const HISTORY_LIMIT = 20;

/** A tool step as saved and shown (no raw input: the label and outcome are enough for the UI). */
export type SavedStep = { tool: string; outcome: AuditOutcome; message: string };

export type ChatItem =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "agent"; text: string; steps: SavedStep[]; vote?: string | null };

/** The person's own conversations, newest first. Never anyone else's. */
export function listConversations(user: CurrentUser) {
  return dbFor(user.org.id).conversation.findMany({
    where: { employeeId: user.id },
    orderBy: { updatedAt: "desc" },
    take: 30,
    select: { id: true, title: true, updatedAt: true },
  });
}

/** A conversation only if it belongs to this person; otherwise null. */
export async function getConversation(user: CurrentUser, id: string) {
  return dbFor(user.org.id).conversation.findFirst({
    where: { id, employeeId: user.id },
    include: { messages: { orderBy: { createdAt: "asc" }, include: { feedback: { select: { vote: true } } } } },
  });
}

/** Saved rows → what the chat screen shows: tool rows are folded into the agent reply that follows them. */
export function toChatItems(messages: { id: string; role: string; content: string; feedback?: { vote: string } | null }[]): ChatItem[] {
  const items: ChatItem[] = [];
  let pending: SavedStep[] = [];
  for (const m of messages) {
    if (m.role === "user") items.push({ id: m.id, role: "user", text: m.content });
    else if (m.role === "tool") pending.push(JSON.parse(m.content) as SavedStep);
    else if (m.role === "assistant") {
      items.push({ id: m.id, role: "agent", text: m.content, steps: pending, vote: m.feedback?.vote ?? null });
      pending = [];
    }
  }
  return items;
}

/** The text-only history the model sees (tool details are summarised in the replies). */
export async function modelHistory(user: CurrentUser, conversationId: string): Promise<ChatMessage[]> {
  const rows = await dbFor(user.org.id).message.findMany({
    where: { conversationId, conversation: { employeeId: user.id }, role: { in: ["user", "assistant"] } },
    orderBy: { createdAt: "desc" },
    take: HISTORY_LIMIT,
  });
  return rows.reverse().map((r) => ({ role: r.role as "user" | "assistant", content: r.content }));
}

export async function startConversation(user: CurrentUser, firstMessage: string) {
  const title = firstMessage.length > 60 ? `${firstMessage.slice(0, 57)}…` : firstMessage;
  return dbFor(user.org.id).conversation.create({ data: { employeeId: user.id, title } });
}

export function saveUserMessage(user: CurrentUser, conversationId: string, text: string, button = false) {
  return dbFor(user.org.id).message.create({ data: { conversationId, role: "user", content: text, button } });
}

/** Saves the tool steps, then the reply, and bumps the conversation to the top of the list. Returns the reply's id. */
export async function saveAgentTurn(user: CurrentUser, conversationId: string, steps: ToolStep[], reply: string, button = false) {
  const db = dbFor(user.org.id);
  for (const s of steps) {
    const saved: SavedStep = { tool: s.tool, outcome: s.result.outcome, message: s.result.message };
    await db.message.create({ data: { conversationId, role: "tool", content: JSON.stringify(saved) } });
  }
  const { id } = await db.message.create({ data: { conversationId, role: "assistant", content: reply, button } });
  await db.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
  return id;
}
