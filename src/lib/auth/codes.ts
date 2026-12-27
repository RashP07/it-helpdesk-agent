// The 6-digit codes people sign in with. A code proves one thing: whoever typed it can read that inbox.
// What that email may do is decided in accounts.ts.
//
// - Only a keyed hash of the code, the email and the network address is saved, for a day.
// - A code works once, for 10 minutes, for 5 tries, and only in the browser that asked: its id is in that
//   browser's encrypted cookie. So asking for a code for someone else gets you nothing, and can't cancel theirs.
// - Limits count every code asked for, used or not. Six digits are few, so what matters is how many tries
//   someone gets in total: 30 codes a day is 150 tries at a million possibilities.
// - A browser that signed in with this email before has its own allowance. Otherwise a stranger could keep
//   someone out by using up theirs.

import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { DAY_MS } from "@/lib/days";
import { allCompaniesDb } from "@/lib/db";
import { mailSender, type Sender } from "@/lib/email";

export const CODE_MINUTES = 10;
export const RESEND_SECONDS = 60;
const MAX_TRIES = 5;
const MINUTE = 60_000;

const setting = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

function keyed(kind: string, value: string) {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET must be set to 32+ characters in .env.");
  return createHmac("sha256", secret).update(`${kind}\n${value}`).digest("hex");
}
export const emailMark = (email: string) => keyed("email", email);

export type SentCode = { ok: true; id: string; /** Development only: nothing was really sent, so the page shows it. */ shown?: string };
type Refused = { ok: false; error: "too_many_codes" | "mail_failed" | "no_mail" };

/** Makes a code and sends it at once. The answer is the same whether or not anyone here has that email. */
export async function sendCode(
  o: { email: string; known: boolean; network: string | null; /** This browser's earlier code: a new one ends it. */ previousId?: string },
  now = new Date(), send: Sender | null = mailSender(),
): Promise<SentCode | Refused> {
  if (!send) return { ok: false, error: "no_mail" };
  const codes = allCompaniesDb.loginCode;
  await codes.deleteMany({ where: { createdAt: { lt: new Date(+now - DAY_MS) } } });

  const code = String(randomInt(1_000_000)).padStart(6, "0");
  const emailHash = emailMark(o.email);
  const networkHash = o.network ? keyed("network", o.network) : null;
  // Saved first and counted after, so many requests at the same moment can't all slip under a limit.
  const { id } = await codes.create({ data: { emailHash, networkHash, known: o.known, codeHash: "", createdAt: now, expiresAt: new Date(+now + CODE_MINUTES * MINUTE) } });
  const since = (minutes: number) => ({ gt: new Date(+now - minutes * MINUTE) });
  const forEmail = { emailHash, known: o.known };
  const counts = await Promise.all([
    codes.count({ where: { ...forEmail, createdAt: since(15) } }).then((n) => n > 5),
    codes.count({ where: { ...forEmail, createdAt: since(24 * 60) } }).then((n) => n > 30),
    // A whole office can share one address, so this one is generous. Known browsers don't count here.
    networkHash && !o.known && codes.count({ where: { networkHash, known: false, createdAt: since(60) } }).then((n) => n > setting("CODES_PER_NETWORK_PER_HOUR", 300)),
    !o.known && codes.count({ where: { known: false, createdAt: since(60) } }).then((n) => n > setting("CODES_PER_HOUR", 2000)),
  ]);
  if (counts.some(Boolean)) {
    await codes.delete({ where: { id } });
    return { ok: false, error: "too_many_codes" };
  }
  await codes.update({ where: { id }, data: { codeHash: keyed("code", `${id}\n${code}`) } });
  if (o.previousId) await codes.updateMany({ where: { id: o.previousId, emailHash, usedAt: null }, data: { usedAt: now } });

  try {
    const how = await send({ to: o.email, subject: "Your sign-in code", text: codeEmail(code) });
    return { ok: true, id, ...(how === "TEST" && { shown: code }) };
  } catch (err) {
    // Never the message of the email: it holds the code.
    console.error("[sign-in code]", err instanceof Error ? err.name : "couldn't send");
    await codes.update({ where: { id }, data: { usedAt: now } });
    return { ok: false, error: "mail_failed" };
  }
}

const codeEmail = (code: string) => [
  "Hello,", "",
  `Your code to sign in to the IT help desk is: ${code}`, "",
  `It works once, for ${CODE_MINUTES} minutes, and only in the browser where you asked for it.`,
  "Don't give it to anyone. Nobody from IT will ever ask you for it.", "",
  "If you didn't ask for a code, you can ignore this email. Nobody can sign in without it.",
].join("\n");

/** Is this the code? Each call uses up a try, before the code is looked at, so tries at the same moment all count. */
export async function checkCode(o: { id: string; email: string; code: string }, now = new Date()): Promise<{ ok: true } | { ok: false; error: "code_wrong" | "code_expired" }> {
  const codes = allCompaniesDb.loginCode;
  const open = { id: o.id, emailHash: emailMark(o.email), usedAt: null, expiresAt: { gt: now } };
  const mine = await codes.updateMany({ where: { ...open, tries: { lt: MAX_TRIES } }, data: { tries: { increment: 1 } } });
  const row = mine.count === 1 ? await codes.findUnique({ where: { id: o.id } }) : null;
  if (!row?.codeHash) return { ok: false, error: "code_expired" };
  const right = timingSafeEqual(Buffer.from(row.codeHash), Buffer.from(keyed("code", `${o.id}\n${o.code}`)));
  if (!right) return { ok: false, error: row.tries >= MAX_TRIES ? "code_expired" : "code_wrong" };
  // Two people typing it at once: only one of them uses it.
  const used = await codes.updateMany({ where: open, data: { usedAt: now } });
  return used.count === 1 ? { ok: true } : { ok: false, error: "code_expired" };
}

/** The address a request came from: the last one, which our own host adds. Earlier ones can be made up by the sender. */
export const networkOf = (h: Headers) => h.get("x-forwarded-for")?.split(",").pop()?.trim() || null;
