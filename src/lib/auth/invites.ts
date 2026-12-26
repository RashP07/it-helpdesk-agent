// One person's invite link.

import { createHash, randomBytes } from "node:crypto";
import { DAY_MS } from "@/lib/days";
import type { OrgTx } from "@/lib/db";

export const INVITE_DAYS = 7;
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Makes someone's link and replaces any earlier one. Returned once and never stored: only its hash is. */
export async function makeInvite(tx: OrgTx, employeeId: string, createdById: string, now = new Date()) {
  const token = randomBytes(32).toString("base64url");
  await tx.invite.deleteMany({ where: { employeeId } });
  await tx.invite.create({ data: { employeeId, tokenHash: hashToken(token), createdById, createdAt: now, expiresAt: new Date(+now + INVITE_DAYS * DAY_MS) } });
  return token;
}
