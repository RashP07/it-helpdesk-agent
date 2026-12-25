// Which company's HR system is calling /api/hr-webhook. Each company makes its own key on the Settings
// page. Only the key's hash is stored, so nobody can read a working key from the database.

import { createHash, randomBytes } from "node:crypto";
import { allCompaniesDb } from "@/lib/db";

const PREFIX = "hrkey_";
export const newHrKey = () => PREFIX + randomBytes(32).toString("base64url");
export const hashHrKey = (key: string) => createHash("sha256").update(key).digest("hex");

/** The company a key belongs to, or null. The key is 256 random bits, so it can't be guessed. */
export async function companyForHrKey(key: string) {
  if (!key.startsWith(PREFIX) || key.length > 100) return null;
  const row = await allCompaniesDb.hrKey.findUnique({ where: { keyHash: hashHrKey(key) }, include: { org: { select: { id: true, name: true } } } });
  return row?.org ?? null;
}

// ---------------------------------------------------------------- Too many calls
// Kept in memory, so each server counts for itself. The hourly limit in the webhook is counted in the database.

const seen = new Map<string, number[]>();

/** True if `who` has made fewer than `max` calls in the last minute. Counts this one. */
export function withinMinuteLimit(who: string, max: number, now = Date.now()) {
  const recent = (seen.get(who) ?? []).filter((t) => t > now - 60_000);
  const ok = recent.length < max;
  if (ok) recent.push(now);
  seen.set(who, recent);
  return ok;
}
