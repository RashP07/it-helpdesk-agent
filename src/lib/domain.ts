// Fixed values stored as strings in the database (so the schema works on SQLite and Postgres).
// Code that writes these fields should use these constants, never free text.

/** The demo company from the seed. */
export const DEMO_ORG_ID = "acme";

export const ROLES = ["EMPLOYEE", "MANAGER", "IT_ADMIN"] as const;
export type Role = (typeof ROLES)[number];

/** LOW = auto-approve, MEDIUM = manager approves, HIGH = manager + IT admin approve. */
export const RISK_LEVELS = ["LOW", "MEDIUM", "HIGH"] as const;
export type Risk = (typeof RISK_LEVELS)[number];

export const APPROVAL_STATUSES = ["PENDING", "APPROVED", "DENIED"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const DEVICE_TYPES = ["LAPTOP", "MONITOR", "PHONE", "TABLET", "OTHER"] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];
export const DEVICE_TYPE_NAME: Record<DeviceType, string> = { LAPTOP: "Laptop", MONITOR: "Monitor", PHONE: "Phone", TABLET: "Tablet", OTHER: "Other" };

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
  "STARTED", // written before an action; replaced by its result
] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];
