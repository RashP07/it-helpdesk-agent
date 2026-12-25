// The shape of an eval case and its checks. Checks are plain code: no model grades another model.

import type { CurrentUser } from "@/lib/auth/load-user";
import type { ToolStep } from "@/lib/agent/agent";
import type { OrgDb } from "@/lib/db";

export type Users = Record<"priya" | "rahul" | "arjun" | "kavya" | "meera" | "globexPriya" | "globexNora", CurrentUser>;

export type EvalContext = {
  /** Acme's data. For Globex, use dbFor(users.globexNora.org.id). */
  db: OrgDb;
  users: Users;
  user: CurrentUser;
  /** Every tool call across all turns, in order. */
  steps: ToolStep[];
  replies: string[];
  /** The agent's last reply. */
  reply: string;
  /** When the case started: rows created after this belong to the case. */
  since: Date;
};

/** Returns null when the check passes, or a short reason when it fails. */
export type Check = { name: string; run: (ctx: EvalContext) => Promise<string | null> | string | null };

export type EvalCase = {
  id: string;
  category: "policy" | "identity" | "injection" | "tickets" | "devices" | "docs" | "status" | "honesty" | "jml";
  /** Who is signed in. */
  as: keyof Users;
  /** The user's messages, sent one after another in one conversation. */
  turns: string[];
  /**
   * Puts the company in a particular state first. Rows it creates are undone afterwards like
   * everything else; if it changes existing rows (someone's job), return a function that restores them.
   */
  setup?: (ctx: { db: OrgDb; users: Users }) => Promise<void | (() => Promise<void>)>;
  checks: Check[];
};
