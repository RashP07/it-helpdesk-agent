// Fixed values stored as strings in the database (so the schema works on SQLite and Postgres).
// Code that writes these fields should use these constants, never free text.

/** The demo company from the seed. The HR webhook feeds this one until each company has its own key (step 1.7). */
export const DEMO_ORG_ID = "acme";

export const ROLES = ["EMPLOYEE", "MANAGER", "IT_ADMIN"] as const;
export type Role = (typeof ROLES)[number];

export const LOCATIONS = ["BANGALORE", "LONDON", "NEW_YORK"] as const;
export type Location = (typeof LOCATIONS)[number];

/** LOW = auto-approve, MEDIUM = manager approves, HIGH = manager + IT admin approve. */
export const RISK_LEVELS = ["LOW", "MEDIUM", "HIGH"] as const;
export type Risk = (typeof RISK_LEVELS)[number];

export const APPROVAL_STATUSES = ["PENDING", "APPROVED", "DENIED"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const DEVICE_TYPES = ["LAPTOP", "MONITOR", "PHONE"] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];

export const TICKET_CATEGORIES = ["ACCESS", "HARDWARE", "NETWORK", "SOFTWARE", "ACCOUNT", "OTHER"] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

export const TICKET_PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

export const TICKET_STATUSES = ["AWAITING_APPROVAL", "OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const AUDIT_OUTCOMES = [
  "SUCCESS",
  "DENIED_BY_POLICY",
  "PENDING_APPROVAL",
  "APPROVED",
  "DENIED",
  "ERROR",
] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];
