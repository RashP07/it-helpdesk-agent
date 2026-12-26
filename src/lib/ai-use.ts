// What the AI costs. One row for each call to the AI service: which model, how much text and the price the
// service reported. Never what was asked or by whom.
//
// Kept apart from the chats, so the cost stays right when a chat is deleted. If a row can't be saved the
// person still gets their answer. A call that times out has no row: the service doesn't say what it cost.

import { dbFor } from "@/lib/db";

/** CHAT = the agent thinking and answering, SEARCH = looking through the help articles, ARTICLE = preparing an article for the search. */
export type AiUseKind = "CHAT" | "SEARCH" | "ARTICLE";
/** costUsd is null when the service didn't give a price. */
export type AiUse = { model: string; promptTokens?: number; completionTokens?: number; costUsd: number | null };

export async function saveAiUse(orgId: string, kind: AiUseKind, use: AiUse) {
  try {
    await dbFor(orgId).aiUse.create({ data: { kind, model: use.model, promptTokens: use.promptTokens, completionTokens: use.completionTokens, costUsd: use.costUsd } });
  } catch (err) {
    console.error("[ai-use] couldn't save the cost:", err instanceof Error ? err.message : err);
  }
}
