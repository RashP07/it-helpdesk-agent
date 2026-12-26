// One change made by an admin outside the chat: all of it or none of it, with its audit row in the same
// transaction. A refused try is recorded too.

import type { CurrentUser } from "@/lib/auth/load-user";
import { writeAudit, writeAuditAlone, type AuditEntry } from "@/lib/audit";
import { dbFor, isUniqueClash, type OrgTx } from "@/lib/db";

export type Result = { ok: boolean; message: string };
class Refused extends Error {}
/** Stops the change. Nothing is saved, and the person sees the message. */
export const refuse = (message: string): never => { throw new Refused(message); };

type Options = {
  /** Why this person may not do it at all, or null if they may. */
  notAllowed: string | null;
  /** Shown when a value that must be unique is already taken. */
  clash?: string;
  /** For changes with many rows, such as an upload. */
  timeoutMs?: number;
};

export async function change(
  actor: CurrentUser, action: string, input: object, { notAllowed, clash = "That name is already used.", timeoutMs }: Options,
  run: (tx: OrgTx) => Promise<string | { message: string; record?: object; about?: Pick<AuditEntry, "subjectId" | "requestId" | "ticketId"> }>,
): Promise<Result> {
  const db = dbFor(actor.org.id);
  try {
    if (notAllowed) refuse(notAllowed);
    const message = await db.$transaction(async (tx) => {
      const done = await run(tx);
      const { message, record = input, about } = typeof done === "string" ? { message: done } : done;
      await writeAudit(tx, actor.org.id, { actorId: actor.id, action, input: record, outcome: "SUCCESS", detail: message, ...about });
      return message;
    }, timeoutMs ? { timeout: timeoutMs, maxWait: 10_000 } : undefined);
    return { ok: true, message };
  } catch (err) {
    const message = err instanceof Refused ? err.message : isUniqueClash(err) ? clash : null;
    if (!message) throw err;
    await writeAuditAlone(actor.org.id, { actorId: actor.id, action, input, outcome: "DENIED_BY_POLICY", detail: message });
    return { ok: false, message };
  }
}
