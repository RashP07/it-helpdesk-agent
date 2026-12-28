// Emails the app writes. Two steps, so a slow or broken mail service never holds up anyone's work:
//
//   writeEmail()     saves it (status WAITING), in the same transaction as whatever caused it
//   deliverEmails()  the EMAIL job sends what's waiting, tries again if that fails, and gives up after a while
//
// There's no mail service yet. In development the emails are kept on Settings > Emails so you can read them
// (status TEST). A live app without a service writes none, or months of old ones would go out on the first day.
//
// Sign-in codes don't come through here: they go out at once and are never saved (auth/codes.ts).
//
// An invite's link says who works where. It's made while sending and never saved with the email.

import type { CurrentUser } from "@/lib/auth/load-user";
import { appUrl } from "@/lib/auth/app-url";
import { makeInvite } from "@/lib/auth/invites";
import { demoSignInOn } from "@/lib/auth/mode";
import { DAY_MS } from "@/lib/days";
import { dbFor, type OrgTx } from "@/lib/db";
import { label } from "@/lib/text";

export type EmailKind = "INVITE" | "INVITE_REMINDER" | "NEW_REQUEST" | "WAITING_REQUESTS" | "LAST_DAY" | "TICKET_TIMES" | "EMAIL_CHANGED";
/** Sends one email, or throws. Says whether it really went out, or was only kept here for testing. */
export type Sender = (mail: { to: string; subject: string; text: string }) => Promise<"SENT" | "TEST">;

const keepHere: Sender = async () => "TEST";
/** How emails go out, or null if they can't. Connecting a mail service means returning its sender here. */
export const mailSender = (): Sender | null => (demoSignInOn() ? keepHere : null);
export const emailOn = () => mailSender() !== null;

export const LINK = "{{link}}";
const SIGN_IN = "{{sign-in}}";
const isInvite = (kind: string) => kind === "INVITE" || kind === "INVITE_REMINDER";

type NewEmail = { employeeId: string; kind: EmailKind; subject: string; body: string; askedById?: string; sendTo?: string };
const row = (e: NewEmail) => ({ ...e, subject: label(e.subject, 150), body: e.body.slice(0, 10_000) });

/** Saves emails to be sent. Does nothing while there's no way to send them. */
export async function writeEmails(c: OrgTx, emails: NewEmail[]) {
  if (!emailOn()) return;
  for (let i = 0; i < emails.length; i += 200) await c.email.createMany({ data: emails.slice(i, i + 200).map(row) });
}

// ---------------------------------------------------------------- What the emails say. Plain text, in plain words.

export const greet = (name: string) => `Hello ${name.split(" ")[0]},`;

export function inviteEmail(company: string, person: { name: string; email: string }, askedBy: string, reminder = false) {
  return {
    subject: reminder ? `Reminder: your ${company} IT help desk is waiting for you` : `${askedBy} invited you to the ${company} IT help desk`,
    body: [
      greet(person.name), "",
      reminder
        ? `You haven't joined the ${company} IT help desk yet. Here is a new link; an earlier one no longer works.`
        : `${askedBy} set up an IT help desk for ${company}. You can ask it questions, ask for apps, and see how your requests are going.`,
      "", `Open this link to join: ${LINK}`, "",
      `The link works once, for 7 days. You then sign in with ${person.email} and a code we email you. There's no password.`,
      `After that, or if the link has expired, sign in here: ${SIGN_IN}`,
      "If you didn't expect this email, you can ignore it.",
    ].join("\n"),
  };
}

/** To the old address of someone who signed in with it: a changed email decides who gets in as them. */
export const emailChanged = (company: string, person: { id: string; name: string; email: string }, changedBy: string) => ({
  employeeId: person.id, kind: "EMAIL_CHANGED" as const, sendTo: person.email,
  subject: `Your email for the ${company} IT help desk was changed`,
  body: [
    greet(person.name), "",
    `${changedBy} changed the email you use for the ${company} IT help desk. This address no longer signs you in.`, "",
    "If you expected this, there's nothing to do. If not, tell your IT team today.",
  ].join("\n"),
});

// ---------------------------------------------------------------- Sending

const PER_RUN = 100; // one company's share of a run
const MAX_TRIES = 6;
const SENDING_FOR = 10 * 60_000; // longer than this means the app stopped in the middle
const KEEP_DAYS = 90;
/** 2, 4, 8, 16, 32 minutes. */
const waitAfter = (attempts: number) => 2 ** attempts * 60_000;

export async function deliverEmails(org: CurrentUser["org"], now = new Date(), send = mailSender()) {
  const db = dbFor(org.id);
  await db.email.deleteMany({ where: { createdAt: { lt: new Date(+now - KEEP_DAYS * DAY_MS) }, status: { notIn: ["WAITING", "SENDING"] } } });
  // The app stopped while sending these. They may have gone out, so they aren't sent a second time.
  await db.email.updateMany({ where: { status: "SENDING", nextTryAt: { lt: now } }, data: { status: "FAILED", problem: "The app stopped while sending it. It may or may not have arrived." } });
  if (!send) return;

  const waiting = await db.email.findMany({ where: { status: "WAITING", nextTryAt: { lte: now } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: PER_RUN });
  for (const e of waiting) {
    // Whoever changes the status sends it. Two servers can't both do that.
    const mine = await db.email.updateMany({ where: { id: e.id, status: "WAITING" }, data: { status: "SENDING", attempts: { increment: 1 }, nextTryAt: new Date(+now + SENDING_FOR) } });
    if (mine.count !== 1) continue;
    const attempts = e.attempts + 1;
    try {
      // Everything is read again now: they may have left, joined, or got another email address since it was written.
      const to = await db.employee.findUnique({ where: { id: e.employeeId }, include: { account: true } });
      const askedBy = e.askedById ? await db.employee.findUnique({ where: { id: e.askedById } }) : null;
      const drop = !to?.active ? "They don't work here now."
        : isInvite(e.kind) && to.account ? "They can already sign in."
        : isInvite(e.kind) && to.orgAdmin && !askedBy?.orgAdmin ? "They're a company admin, so a company admin has to invite them."
        : null;
      if (!to || drop) {
        await db.email.update({ where: { id: e.id }, data: { status: "DROPPED", problem: drop } });
        continue;
      }
      let text = e.body;
      if (isInvite(e.kind)) {
        const link = `${appUrl(null)}/invite/${await db.$transaction((tx) => makeInvite(tx, to.id, e.askedById!, now))}`;
        text = text.replaceAll(LINK, () => link);
      }
      text = text.replaceAll(SIGN_IN, () => `${appUrl(null)}/login`);
      const address = e.sendTo ?? to.email;
      const status = await send({ to: address, subject: e.subject, text });
      await db.email.update({ where: { id: e.id }, data: { status, sentTo: address, sentAt: now, problem: null } });
    } catch (err) {
      console.error("[email]", err instanceof Error ? err.message : "couldn't send");
      const over = attempts >= MAX_TRIES;
      await db.email.update({
        where: { id: e.id },
        data: { status: over ? "FAILED" : "WAITING", nextTryAt: new Date(+now + waitAfter(attempts)), problem: over ? `Couldn't be sent after ${MAX_TRIES} tries.` : "Couldn't be sent. It will be tried again." },
      });
    }
  }
}
