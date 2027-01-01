// How tool steps read in the chat. Plain module: used by server and client components.

import type { SavedStep } from "@/lib/chat/conversations";

export const TOOL_LABEL: Record<string, string> = {
  get_my_profile: "Looked up your profile",
  list_apps: "Checked the apps you can use",
  request_access: "Requested access",
  list_my_requests: "Checked your access requests",
  create_ticket: "Opened a ticket",
  list_my_tickets: "Checked your tickets",
  check_my_devices: "Checked your devices",
  request_mfa_reset: "Asked IT for an MFA reset",
  list_pending_approvals: "Checked requests waiting for you",
  search_docs: "Searched the IT help articles",
  start_fix: "Started the checks in a help article",
  answer_fix_step: "Saved how the check went",
};

export function stepLabel(step: SavedStep) {
  const label = TOOL_LABEL[step.tool] ?? step.tool;
  if (step.outcome === "DENIED_BY_POLICY") return `${label}: refused by policy`;
  if (step.outcome === "ERROR") return `${label}: didn't work, retrying`;
  return label;
}

type BadgeTone = "ok" | "warning" | "danger";

/** A badge under the reply for each action the agent took (not for look-ups). */
export function actionBadge(step: SavedStep): { tone: BadgeTone; text: string } | null {
  const ticket = step.message.match(/#(\d+)/)?.[1];
  if (step.outcome === "PENDING_APPROVAL" && ticket) return { tone: "warning", text: `Ticket #${ticket} sent for approval` };
  if (step.outcome === "PENDING_APPROVAL") return { tone: "warning", text: "Sent for approval" };
  if (step.outcome === "DENIED_BY_POLICY" && step.tool === "request_access") return { tone: "danger", text: "Refused by policy" };
  if (step.outcome !== "SUCCESS") return null;
  if (step.tool === "answer_fix_step" && step.message.startsWith("Great")) return { tone: "ok", text: "Fixed" };
  if (step.tool === "request_access" && step.message.startsWith("Done")) return { tone: "ok", text: "Access granted" };
  if ((step.tool === "create_ticket" || step.tool === "request_mfa_reset" || step.tool === "answer_fix_step") && ticket) return { tone: "ok", text: `Ticket #${ticket} opened` };
  return null;
}
