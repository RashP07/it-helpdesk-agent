import "server-only";
import { db } from "@/lib/db";
import type { ChatMessage, ToolStep } from "@/lib/agent/agent";
import type { AuditOutcome } from "@/lib/domain";

/** How much past conversation the model sees each turn (keeps cost and context bounded). */
const HISTORY_LIMIT = 20;

/** A tool step as saved and shown (no raw input: the label and outcome are enough for the UI). */
export type SavedStep = { tool: string; outcome: AuditOutcome; message: string };

export type ChatItem =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "agent"; text: string; steps: SavedStep[] };

/** The person's own conversations, newest first. Never anyone else's. */
export function listConversations(employeeId: string) {
  return db.conversation.findMany({
    where: { employeeId },
    orderBy: { updatedAt: "desc" },
    take: 30,
    select: { id: true, title: true, updatedAt: true },
  });
}

/** A conversation only if it belongs to this person; otherwise null. */
export async function getConversation(employeeId: string, id: string) {
  return db.conversation.findFirst({
    where: { id, employeeId },
    include: { messages: { orderBy: { createdAt: "asc" } } },
  });
}

/** Saved rows → what the chat screen shows: tool rows are folded into the agent reply that follows them. */
export function toChatItems(messages: { id: string; role: string; content: string }[]): ChatItem[] {
  const items: ChatItem[] = [];
  let pending: SavedStep[] = [];
  for (const m of messages) {
    if (m.role === "user") items.push({ id: m.id, role: "user", text: m.content });
    else if (m.role === "tool") pending.push(JSON.parse(m.content) as SavedStep);
    else if (m.role === "assistant") {
      items.push({ id: m.id, role: "agent", text: m.content, steps: pending });
      pending = [];
    }
  }
  return items;
}

/** The text-only history the model sees (tool details are summarised in the replies). */
export async function modelHistory(conversationId: string): Promise<ChatMessage[]> {
  const rows = await db.message.findMany({
    where: { conversationId, role: { in: ["user", "assistant"] } },
    orderBy: { createdAt: "desc" },
    take: HISTORY_LIMIT,
  });
  return rows.reverse().map((r) => ({ role: r.role as "user" | "assistant", content: r.content }));
}

export async function startConversation(employeeId: string, firstMessage: string) {
  const title = firstMessage.length > 60 ? `${firstMessage.slice(0, 57)}…` : firstMessage;
  return db.conversation.create({ data: { employeeId, title } });
}

export function saveUserMessage(conversationId: string, text: string) {
  return db.message.create({ data: { conversationId, role: "user", content: text } });
}

/** Saves the tool steps, then the reply, and bumps the conversation to the top of the list. */
export async function saveAgentTurn(conversationId: string, steps: ToolStep[], reply: string) {
  for (const s of steps) {
    const saved: SavedStep = { tool: s.tool, outcome: s.result.outcome, message: s.result.message };
    await db.message.create({ data: { conversationId, role: "tool", content: JSON.stringify(saved) } });
  }
  await db.message.create({ data: { conversationId, role: "assistant", content: reply } });
  await db.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
}
