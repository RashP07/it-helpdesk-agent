// The agent loop: the model reads the conversation, may ask for tools, the gate runs them,
// results go back to the model, until it writes a reply. The model never runs anything itself.

import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { saveAiUse } from "@/lib/ai-use";
import { complete, failureMessage, LlmError, classify, type LlmUsage } from "@/lib/llm";
import type { CurrentUser } from "@/lib/auth/load-user";
import { rejectTool, runTool } from "./run-tool";
import { toolDefinitionsFor } from "./tools";
import { systemPrompt } from "./prompt";
import { fixNote } from "@/lib/fixes";
import { asksSeveral, pickModel } from "./route-model";
import type { Budget, ToolResult } from "./types";
import { promptVersion } from "./version";

/** Stops a model that keeps calling tools without answering. */
const MAX_STEPS = 6;

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type ToolStep = { tool: string; input: unknown; result: ToolResult };

export type AgentReply = {
  reply: string;
  steps: ToolStep[];
  /** models: the model used for each call, in order. */
  usage: LlmUsage & { costUsd: number; calls: number; models: string[] };
};

/**
 * Answer the latest message in `history` (which must end with the user's message).
 * Identity comes only from `user` (the session).
 */
export async function runAgent(
  user: CurrentUser,
  history: ChatMessage[],
  options: { onStep?: (step: ToolStep) => void; conversationId?: string } = {},
): Promise<AgentReply> {
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: systemPrompt(user) },
    ...history.map((m) => ({ role: m.role, content: m.content })),
  ];
  const note = await fixNote({ user, conversationId: options.conversationId });
  if (note) messages.push({ role: "system", content: note });
  const tools = toolDefinitionsFor(user.role);
  /** The check to show under the reply. Written by code, so the model can't change a word of it. */
  let show: string | undefined;
  const withCheck = (reply: string) => (show ? `${reply}\n\n${show}`.trim() : reply);
  const steps: ToolStep[] = [];
  let corrected = false;
  const budget: Budget = { calls: 0, changes: 0, readOthersText: false, locked: false };
  const usage = { promptTokens: 0, completionTokens: 0, costUsd: 0, calls: 0, models: [] as string[] };

  for (let step = 0; step < MAX_STEPS; step++) {
    let call;
    const { model } = pickModel(history, steps);
    const by = { model, promptVersion: promptVersion(), conversationId: options.conversationId };
    try {
      usage.models.push(model);
      call = await complete({ messages, tools, tool_choice: "auto", max_tokens: 1500 }, model);
    } catch (err) {
      // Nothing done yet: let the caller show the error. Something already done: say what, so the
      // person isn't left guessing whether their request went through.
      if (steps.length === 0) throw err;
      return { reply: withCheck(partialReply(steps, classify(err))), steps, usage };
    }
    const { response, usage: u } = call;
    usage.calls++;
    usage.promptTokens += u.promptTokens;
    usage.completionTokens += u.completionTokens;
    usage.costUsd += u.costUsd ?? 0;
    await saveAiUse(user.org.id, "CHAT", { model, ...u });

    const message = response.choices[0]?.message;
    if (!message) throw new Error("The model returned no message.");
    const calls = message.tool_calls?.filter((c) => c.type === "function") ?? [];

    if (calls.length === 0) {
      const reply = message.content?.trim() || "Sorry, I couldn't come up with an answer. Please try again.";
      if (!claimsMissingTicket(reply, steps, history)) return { reply: withCheck(reply), steps, usage };
      // It says it opened a ticket, but none was. Give it one chance to open it or take it back.
      if (corrected) return { reply: withCheck(`${reply}\n\nCorrection: no ticket has been opened yet. Say "open the ticket" if you'd like one.`), steps, usage };
      corrected = true;
      messages.push(message as ChatCompletionMessageParam, {
        role: "system",
        content: "Your last reply was not sent, because it says a ticket was opened and no ticket was. If the person wants one, call create_ticket now. Otherwise answer again without saying a ticket was opened.",
      });
      continue;
    }

    // Keep the assistant message exactly as returned (it may carry reasoning the provider needs back).
    messages.push(message as ChatCompletionMessageParam);

    // Calls the model picks together were picked before it saw any of their results, so the lock starts a step later.
    budget.locked = budget.readOthersText;
    for (const call of calls) {
      let input: unknown;
      let result: ToolResult;
      try {
        input = call.function.arguments ? JSON.parse(call.function.arguments) : {};
      } catch {
        input = undefined;
      }
      if (input === undefined) {
        // Bad JSON from the model: tell it, don't run anything (the attempt is still audited).
        input = {};
        result = await rejectTool(call.function.name, call.function.arguments ?? "", { user, budget, by }, "The tool arguments were not valid JSON. Try again.");
      } else {
        // Only JSON errors are caught above: a tool that ran must never be reported as "not run".
        result = await runTool(call.function.name, input, { user, budget, by });
      }
      const done: ToolStep = { tool: call.function.name, input, result };
      steps.push(done);
      options.onStep?.(done);
      if (FIX_TOOLS.includes(done.tool) && (result.show || result.outcome === "SUCCESS")) show = result.show;
      else if (done.tool === "create_ticket" && (input as { for_guided_fix?: boolean }).for_guided_fix && result.outcome === "SUCCESS") show = undefined;
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result.show ? { ...result, show: undefined, shown_by_the_app: result.show, note: SHOWN } : result) });
    }

    // The app's own words are the whole answer, so there's nothing left for the model to write. Unless they asked for something else too.
    const last = steps.at(-1);
    if (last && FIX_TOOLS.includes(last.tool) && last.result.outcome === "SUCCESS" && steps.every((s) => s.tool === "search_docs" || FIX_TOOLS.includes(s.tool)) && !asksSeveral(history)) {
      return { reply: withCheck(last.tool === "start_fix" ? "Let's go through this together, one check at a time." : last.result.message), steps, usage };
    }
  }

  return {
    reply: withCheck("Sorry, this is taking too many steps. Could you rephrase, or should I open a ticket for IT?"),
    steps,
    usage,
  };
}

const FIX_TOOLS = ["start_fix", "answer_fix_step"];
const SHOWN = "The app shows shown_by_the_app under your reply, word for word, with buttons. Don't repeat it or add checks of your own. Write only what's left to say about anything else they asked.";

const TICKET_TOOLS = ["create_ticket", "request_mfa_reset"];
const OPENED_TICKET = /\b(opened|created|raised|logged|filed|submitted)\s+(a|an|your|the|that|this)?\s*([\w-]+\s+){0,4}ticket\b/i;

/** True if the reply says a ticket was opened when none was, in this turn or earlier in the chat. */
export function claimsMissingTicket(reply: string, steps: ToolStep[], history: ChatMessage[] = []) {
  if (steps.some((s) => TICKET_TOOLS.includes(s.tool) && ["SUCCESS", "PENDING_APPROVAL"].includes(s.result.outcome))) return false;
  if (steps.some((s) => s.tool === "answer_fix_step" && /^Ticket #\d+ opened/.test(s.result.message))) return false;
  // Talking about a ticket that exists: it looked their tickets up, or gave a number earlier.
  if (steps.some((s) => s.tool === "list_my_tickets" || s.tool === "list_my_requests")) return false;
  if (history.some((m) => m.role === "assistant" && /ticket #?\d+/i.test(m.content))) return false;
  return reply.replaceAll("\u2019", "'").split(/[.!?\n]/).some((s) => OPENED_TICKET.test(s) && !/n't\b|\b(not|no|never|once|when|if|after|before|until|can|could|would|will|want|to be)\b/i.test(s));
}

/** A reply written by code when the model stops answering partway: what was done, from the tools' own words. */
export function partialReply(steps: ToolStep[], err: LlmError) {
  const done = steps.filter((s) => s.result.outcome !== "ERROR").map((s) => `- ${s.result.message}`);
  const what = done.length ? `Here's what I did before that:\n${done.join("\n")}` : "Nothing was changed.";
  return `${failureMessage(err.kind)} I couldn't finish my answer. ${what}`;
}
