import type { z } from "zod";
import type { AuditOutcome } from "@/lib/domain";
import type { CurrentUser } from "@/lib/auth/load-user";

/** What one chat message has used up so far. The agent loop makes a new one for every message. */
export type Budget = {
  calls: number;
  changes: number;
  /** A tool result held text typed by other people. */
  readOthersText: boolean;
  /** The model has now seen that text, so nothing may be changed until the person's next message. */
  locked: boolean;
};

/** Who the tool runs for. Always built from the session, never from chat text. */
export type ToolContext = {
  user: CurrentUser;
  budget?: Budget;
  /** Which AI asked for it, and in which chat. No AI: the person pressed a button in the chat. For the audit log. */
  by?: { model?: string; promptVersion?: string; conversationId?: string };
};

/** What a tool reports back. `message` is written for the LLM to relay to the employee. */
export type ToolResult = {
  outcome: AuditOutcome;
  message: string;
  data?: unknown;
  /** Shown to the person word for word, under the model's reply or instead of it. For text the model may not change. */
  show?: string;
  /** For the audit log only: the gate takes it out before the model sees the result. */
  log?: { rule?: string; requestId?: string; ticketId?: string };
};

export type Tool<S extends z.ZodType = z.ZodType> = {
  name: string;
  /** Read by the LLM to decide when to call the tool. */
  description: string;
  input: S;
  /** It creates or changes something. Recorded before it runs, and limited per message. */
  changes?: true;
  /** Its result can hold text typed by other people. After that, this message can't change anything. */
  othersText?: true;
  run: (input: z.infer<S>, ctx: ToolContext) => Promise<ToolResult>;
};

export function defineTool<S extends z.ZodType>(tool: Tool<S>): Tool<S> {
  return tool;
}
