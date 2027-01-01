import { z } from "zod";
import type { ChatCompletionFunctionTool } from "openai/resources/chat/completions";
import { canUseTool } from "@/lib/permissions";
import type { Role } from "@/lib/domain";
import type { Tool } from "../types";
import { getMyProfile } from "./profile";
import { listApps, listMyRequests, requestAccess } from "./access";
import { createTicket, listMyTickets, requestMfaReset } from "./tickets";
import { checkMyDevices } from "./devices";
import { listPendingApprovals } from "./approvals";
import { searchHelpDocs } from "./docs";
import { answerFixStep, startFixTool } from "./fix";

export const TOOLS: Tool[] = [
  getMyProfile,
  listApps,
  requestAccess,
  listMyRequests,
  createTicket,
  listMyTickets,
  checkMyDevices,
  requestMfaReset,
  listPendingApprovals,
  searchHelpDocs,
  startFixTool,
  answerFixStep,
] as Tool[];

/** Tool definitions in the OpenAI-compatible function-calling format (used by OpenRouter), only for tools this role may use (Stage 5). */
export function toolDefinitionsFor(role: Role) {
  return TOOLS.filter((t) => canUseTool(role, t.name)).map(
    (t): ChatCompletionFunctionTool => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: z.toJSONSchema(t.input) as Record<string, unknown> },
    }),
  );
}
