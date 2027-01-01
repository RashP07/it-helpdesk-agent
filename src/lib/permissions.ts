// The single place that decides who may do what. The LLM never decides this; code does.

import type { Risk, Role } from "./domain";

// ---------------------------------------------------------------- Pages (Stage 3)

export type PageId = "chat" | "requests" | "profile" | "approvals" | "tickets" | "feedback" | "analytics" | "home" | "people" | "devices" | "articles" | "audit" | "settings";

/** What decides someone's pages: their role, and whether they're also a company admin. */
export type Viewer = { role: Role; orgAdmin: boolean };

export const PAGES: Record<PageId, { label: string; href: string; roles: readonly Role[]; orgAdmins?: true }> = {
  home: { label: "Home", href: "/home", roles: ["IT_ADMIN"], orgAdmins: true },
  chat: { label: "Chat", href: "/chat", roles: ["EMPLOYEE", "MANAGER", "IT_ADMIN"] },
  requests: { label: "My requests", href: "/requests", roles: ["EMPLOYEE", "MANAGER", "IT_ADMIN"] },
  profile: { label: "My profile", href: "/profile", roles: ["EMPLOYEE", "MANAGER", "IT_ADMIN"] }, // only ever their own
  approvals: { label: "Approvals", href: "/approvals", roles: ["MANAGER", "IT_ADMIN"] },
  tickets: { label: "Tickets", href: "/tickets", roles: ["IT_ADMIN"] },
  feedback: { label: "Feedback", href: "/feedback", roles: ["IT_ADMIN"] }, // shows parts of people's chats: IT only
  analytics: { label: "Analytics", href: "/analytics", roles: ["IT_ADMIN"], orgAdmins: true }, // totals only, never a name or a chat
  people: { label: "People", href: "/people", roles: ["IT_ADMIN"], orgAdmins: true },
  devices: { label: "Devices", href: "/devices", roles: ["IT_ADMIN"], orgAdmins: true },
  articles: { label: "Help articles", href: "/articles", roles: ["IT_ADMIN"], orgAdmins: true },
  audit: { label: "Audit log", href: "/audit", roles: ["IT_ADMIN"], orgAdmins: true },
  settings: { label: "Settings", href: "/settings", roles: [], orgAdmins: true },
};

export function canOpenPage(who: Viewer, page: PageId): boolean {
  return PAGES[page].roles.includes(who.role) || (who.orgAdmin && PAGES[page].orgAdmins === true);
}

/** Pages to show in this person's navigation. */
export function pagesFor(who: Viewer): PageId[] {
  return (Object.keys(PAGES) as PageId[]).filter((p) => canOpenPage(who, p));
}

// ---------------------------------------------------------------- Tools (Stage 4)

export const ALL_ROLES: readonly Role[] = ["EMPLOYEE", "MANAGER", "IT_ADMIN"];
export const APPROVER_ROLES: readonly Role[] = ["MANAGER", "IT_ADMIN"];

/** Which roles may call each tool. A tool missing here can't be called by anyone. */
export const TOOL_ROLES: Record<string, readonly Role[]> = {
  get_my_profile: ALL_ROLES,
  list_apps: ALL_ROLES,
  request_access: ALL_ROLES,
  list_my_requests: ALL_ROLES,
  create_ticket: ALL_ROLES,
  list_my_tickets: ALL_ROLES,
  check_my_devices: ALL_ROLES,
  request_mfa_reset: ALL_ROLES,
  list_pending_approvals: APPROVER_ROLES,
  search_docs: ALL_ROLES, // which articles each role may read is checked inside the search
  start_fix: ALL_ROLES, // and here again
  answer_fix_step: ALL_ROLES,
};

export function canUseTool(role: Role, tool: string): boolean {
  return TOOL_ROLES[tool]?.includes(role) ?? false;
}

// ---------------------------------------------------------------- App access policy

export type AccessDecision =
  | { kind: "ALREADY_HAS" }
  | { kind: "NOT_ELIGIBLE"; reason: string }
  | { kind: "AUTO_APPROVE" }
  | { kind: "NEEDS_MANAGER" }
  | { kind: "NEEDS_MANAGER_AND_IT" };

export type AppPolicy = { name: string; risk: Risk; allStaff: boolean; departmentIds: string[] };

/**
 * Decide what happens when someone asks for an app.
 * 1. Already has it → nothing to do.
 * 2. Their department isn't allowed this app → refused (no approval can override this).
 * 3. Otherwise by risk: LOW → granted now, MEDIUM → manager approves, HIGH → manager then IT admin.
 */
export function decideAccess(
  person: { departmentId: string },
  app: AppPolicy,
  alreadyHas: boolean,
): AccessDecision {
  if (alreadyHas) return { kind: "ALREADY_HAS" };
  if (!app.allStaff && !app.departmentIds.includes(person.departmentId)) {
    return { kind: "NOT_ELIGIBLE", reason: `${app.name} is only available to: ${app.departmentIds.join(", ")}.` };
  }
  if (app.risk === "LOW") return { kind: "AUTO_APPROVE" };
  if (app.risk === "MEDIUM") return { kind: "NEEDS_MANAGER" };
  return { kind: "NEEDS_MANAGER_AND_IT" };
}
