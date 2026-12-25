// The gate. Every tool call from the agent goes through runTool, in this order:
//   1. the tool exists            → else ERROR
//   2. the input is valid (Zod)   → else ERROR
//   3. the role may use the tool  → else DENIED_BY_POLICY
//   4. run it (the tool applies the business rules: grant now, or wait for approval)
//   5. write one audit row, whatever happened
// The LLM only proposes a call. This code decides whether and how it runs.

import { dbFor } from "@/lib/db";
import { canUseTool } from "@/lib/permissions";
import { TOOLS } from "./tools";
import type { ToolContext, ToolResult } from "./types";

export async function runTool(name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolResult> {
  const result = await decideAndRun(name, rawInput, ctx);
  await audit(name, JSON.stringify(rawInput ?? {}), ctx, result);
  return result;
}

/** A tool call refused before it could run (e.g. the model sent broken JSON). Audited like any other call. */
export async function rejectTool(name: string, rawArguments: string, ctx: ToolContext, message: string): Promise<ToolResult> {
  const result: ToolResult = { outcome: "ERROR", message };
  await audit(name, rawArguments.slice(0, 2000), ctx, result);
  return result;
}

/**
 * Writes the audit row. If that write fails, the tool's real result is still returned: the action
 * did happen, and saying otherwise would make the model try it again.
 */
async function audit(action: string, input: string, ctx: ToolContext, result: ToolResult) {
  try {
    await dbFor(ctx.user.org.id).auditLog.create({ data: { actorId: ctx.user.id, action, input, outcome: result.outcome, detail: result.message } });
  } catch (err) {
    console.error(`[audit] couldn't record "${action}":`, err instanceof Error ? err.message : err);
  }
}

async function decideAndRun(name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolResult> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { outcome: "ERROR", message: `Unknown tool "${name}".` };

  const parsed = tool.input.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
    return { outcome: "ERROR", message: `Invalid input for ${name}: ${issues}` };
  }

  if (!canUseTool(ctx.user.role, name)) {
    return { outcome: "DENIED_BY_POLICY", message: `Your role can't use ${name}.` };
  }

  try {
    return await tool.run(parsed.data, ctx);
  } catch (err) {
    console.error(`[tool ${name}]`, err);
    return { outcome: "ERROR", message: "Something went wrong running this action. IT has been notified in the log." };
  }
}
