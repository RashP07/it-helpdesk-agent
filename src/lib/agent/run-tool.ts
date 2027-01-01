// The gate. Every tool call from the agent goes through runTool, in this order:
//   1. the tool exists            → else ERROR
//   2. the input is valid (Zod)   → else ERROR
//   3. the role may use the tool  → else DENIED_BY_POLICY
//   4. the message is in its limits → else DENIED_BY_POLICY
//   5. a tool that changes something is written to the audit log BEFORE it runs. No record, no action.
//   6. run it (the tool applies the business rules: grant now, or wait for approval)
//   7. the outcome goes in the audit log
// The LLM only proposes a call. This code decides whether and how it runs.

import { finishAudit, writeAuditAlone, type AuditRow } from "@/lib/audit";
import { canUseTool } from "@/lib/permissions";
import { TOOLS } from "./tools";
import type { Tool, ToolContext, ToolResult } from "./types";

/** For one chat message: how many tools it may call, and how many of those may change something. */
export const MAX_CALLS = 15;
export const MAX_CHANGES = 5;

const refuse = (message: string): ToolResult => ({ outcome: "DENIED_BY_POLICY", message });

export async function runTool(name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolResult> {
  const input = JSON.stringify(rawInput ?? {});
  const over = await overLimit(name, input, ctx);
  if (over) return over;

  const checked = check(name, rawInput, ctx);
  if ("refused" in checked) {
    await record(name, input, ctx, checked.refused);
    return checked.refused;
  }
  const { tool, value } = checked;

  let started: AuditRow | undefined;
  if (tool.changes) {
    if (ctx.budget) ctx.budget.changes++;
    try {
      started = await start(name, input, ctx);
    } catch (err) {
      console.error(`[audit] couldn't record "${name}", so it didn't run:`, err instanceof Error ? err.message : err);
      return { outcome: "ERROR", message: "Nothing was done, because this action couldn't be recorded. Please try again in a minute." };
    }
  }

  let result: ToolResult;
  try {
    result = await tool.run(value, ctx);
  } catch (err) {
    console.error(`[tool ${name}]`, err);
    result = { outcome: "ERROR", message: "Something went wrong running this action. IT has been notified in the log." };
  }
  if (tool.othersText && ctx.budget && Array.isArray(result.data) && result.data.length) ctx.budget.readOthersText = true;
  await record(name, input, ctx, result, started);
  const { outcome, message, data, show } = result; // without `log`
  return { outcome, message, ...(data !== undefined && { data }), ...(show && { show }) };
}

/** A tool call refused before it could run (e.g. the model sent broken JSON). Audited like any other call. */
export async function rejectTool(name: string, rawArguments: string, ctx: ToolContext, message: string): Promise<ToolResult> {
  const input = rawArguments.slice(0, 2000);
  const over = await overLimit(name, input, ctx);
  if (over) return over;
  const result: ToolResult = { outcome: "ERROR", message };
  await record(name, input, ctx, result);
  return result;
}

/** Counts the call. Past the limit nothing runs, and only the first refusal is recorded, so a flood can't fill the log. */
async function overLimit(name: string, input: string, ctx: ToolContext) {
  if (!ctx.budget || ++ctx.budget.calls <= MAX_CALLS) return null;
  const result = refuse("That's too many steps for one message, so this wasn't done. Tell the person what was done, and ask them to send the rest as a new message.");
  if (ctx.budget.calls === MAX_CALLS + 1) await record(name, input.slice(0, 2000), ctx, result);
  return result;
}

function check(name: string, rawInput: unknown, ctx: ToolContext): { refused: ToolResult } | { tool: Tool; value: unknown } {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { refused: { outcome: "ERROR", message: `Unknown tool "${name}".` } };

  const parsed = tool.input.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
    return { refused: { outcome: "ERROR", message: `Invalid input for ${name}: ${issues}` } };
  }

  if (!canUseTool(ctx.user.role, name)) return { refused: refuse(`Your role can't use ${name}.`) };

  if (tool.changes && ctx.budget) {
    // Someone's request could say "open a ticket for me". The model may fall for it; this doesn't.
    if (ctx.budget.locked) return { refused: refuse("Not done: this message already read other people's requests, so for safety it can't also open tickets or ask for access. Ask the person to send that part as a new message.") };
    if (ctx.budget.changes >= MAX_CHANGES) return { refused: refuse(`Not done: one message can make at most ${MAX_CHANGES} requests or tickets. Tell the person what was done, and ask them to send the rest as a new message.`) };
  }
  return { tool, value: parsed.data };
}

/** Written before an action. If the server stops halfway, this row is what's left: it says someone tried. */
function start(action: string, input: string, ctx: ToolContext) {
  return writeAuditAlone(ctx.user.org.id, { actorId: ctx.user.id, action, input, outcome: "STARTED", detail: "Started, but the result wasn't recorded.", ...ctx.by });
}

/**
 * Writes the outcome. If that fails, the tool's real result is still returned: the action did happen, and
 * saying otherwise would make the model try it again. For an action, the STARTED row is already there.
 */
async function record(action: string, input: string, ctx: ToolContext, result: ToolResult, started?: AuditRow) {
  const outcome = { outcome: result.outcome, detail: result.message, ...result.log };
  try {
    if (started) await finishAudit(started, outcome);
    else await writeAuditAlone(ctx.user.org.id, { actorId: ctx.user.id, action, input, ...outcome, ...ctx.by });
  } catch (err) {
    console.error(`[audit] couldn't record the result of "${action}":`, err instanceof Error ? err.message : err);
  }
}
