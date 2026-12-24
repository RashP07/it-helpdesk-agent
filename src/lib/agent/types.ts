import type { z } from "zod";
import type { AuditOutcome } from "@/lib/domain";
import type { CurrentUser } from "@/lib/auth/load-user";

/** Who the tool runs for. Always built from the session, never from chat text. */
export type ToolContext = { user: CurrentUser };

/** What a tool reports back. `message` is written for the LLM to relay to the employee. */
export type ToolResult = {
  outcome: AuditOutcome;
  message: string;
  data?: unknown;
};

export type Tool<S extends z.ZodType = z.ZodType> = {
  name: string;
  /** Read by the LLM to decide when to call the tool. */
  description: string;
  input: S;
  run: (input: z.infer<S>, ctx: ToolContext) => Promise<ToolResult>;
};

export function defineTool<S extends z.ZodType>(tool: Tool<S>): Tool<S> {
  return tool;
}
