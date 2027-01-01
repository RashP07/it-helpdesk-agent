// Chat rate limits (Stage 12): every message costs money, so nobody can run up the bill.
//
// - Per person: RATE_LIMIT_PER_HOUR messages in any 60 minutes (default 20).
// - Each company together, so one busy company can't lock out another: RATE_LIMIT_TOTAL_PER_HOUR (default
//   300), or 2 for each person who has connected their account if that's more, up to 5,000. Only connected
//   accounts count: uploading a long list of made-up people doesn't raise it. The demo lets anyone sign in
//   as any demo user, so the per-person limit alone isn't enough.
//
// Pressing a button under a check uses no AI, so it doesn't count.
// Counted from the saved chat messages, so it holds across server restarts and several servers.
// Two messages sent at the very same moment can both get through at the limit; that's acceptable.

import type { CurrentUser } from "@/lib/auth/load-user";
import { dbFor } from "@/lib/db";

const HOUR = 60 * 60 * 1000;

function limit(name: string, fallback: number) {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}
export const perUserLimit = () => limit("RATE_LIMIT_PER_HOUR", 20);
export const totalLimit = (connected: number) => Math.max(limit("RATE_LIMIT_TOTAL_PER_HOUR", 300), Math.min(connected * 2, 5000));

export type LimitCheck =
  | { ok: true; remaining: number }
  | { ok: false; retryAfterSeconds: number; message: string };

function wait(oldest: Date | undefined, now: Date) {
  // The window frees up when the oldest message in it turns an hour old.
  const ms = oldest ? oldest.getTime() + HOUR - now.getTime() : HOUR;
  return Math.max(60, Math.ceil(ms / 1000));
}
function inWords(seconds: number) {
  const minutes = Math.ceil(seconds / 60);
  return minutes <= 1 ? "about a minute" : minutes < 60 ? `about ${minutes} minutes` : "about an hour";
}

export async function checkChatLimit(user: CurrentUser, now = new Date()): Promise<LimitCheck> {
  const db = dbFor(user.org.id);
  const since = new Date(now.getTime() - HOUR);
  const mine = { role: "user", button: false, createdAt: { gte: since }, conversation: { employeeId: user.id } };
  const all = { role: "user", button: false, createdAt: { gte: since } };
  const [myCount, allCount, connected] = await Promise.all([db.message.count({ where: mine }), db.message.count({ where: all }), db.account.count()]);

  const userMax = perUserLimit();
  if (myCount >= userMax) {
    const oldest = await db.message.findFirst({ where: mine, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
    const retry = wait(oldest?.createdAt, now);
    return { ok: false, retryAfterSeconds: retry, message: `You've sent ${userMax} messages in the last hour, which is the limit. You can send more in ${inWords(retry)}. For something urgent, call the IT desk.` };
  }
  if (allCount >= totalLimit(connected)) {
    const oldest = await db.message.findFirst({ where: all, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
    const retry = wait(oldest?.createdAt, now);
    return { ok: false, retryAfterSeconds: retry, message: `The assistant is handling a lot of messages right now. Please try again in ${inWords(retry)}.` };
  }
  return { ok: true, remaining: userMax - myCount - 1 };
}
