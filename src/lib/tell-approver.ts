// Tells the people who have to decide a request, the moment it starts waiting for them: a message in the app and
// an email. Both are saved in the same transaction as the request, so a request never waits without anyone knowing.
// If nothing happens after that, the REMINDERS job takes over (jobs/reminders.ts).

import { appUrl } from "@/lib/auth/app-url";
import { decidersNow, itReviewers, withStandIn } from "@/lib/cover";
import type { OrgTx } from "@/lib/db";
import { emailOn, greet, writeEmails } from "@/lib/email";

/** Someone who sends request after request can't fill an inbox. Past this, the app's own message and the reminder remain. */
export const EMAILS_AN_HOUR = 10;

type Waits = { approvalId: string } | { ticketId: string };

/**
 * `moved`: these went to someone else because of a job change. The new approver already gets a message about
 * everything that changed for them, so only their stand-in gets one here. The email goes out either way.
 */
export async function tellApprovers(tx: OrgTx, waiting: Waits[], { moved = false, now = new Date() } = {}) {
  const people = new Map<string, { name: string; note: string[]; mail: string[] }>();
  const add = (p: { id: string; name: string }, mail: string, note: string | null) => {
    const d = people.get(p.id) ?? { name: p.name, note: [], mail: [] };
    d.mail.push(mail);
    if (note) d.note.push(note);
    people.set(p.id, d);
  };

  for (const w of waiting) {
    if ("approvalId" in w) {
      const a = await tx.approval.findUnique({ where: { id: w.approvalId }, include: { requester: { select: { name: true } }, app: { select: { name: true } }, approver: withStandIn } });
      if (a?.status !== "PENDING") continue;
      const second = a.needsItReview && a.managerApprovedAt;
      const text = `${a.requester.name} asks for ${a.app.name}${second ? " (second approval, from IT)" : ""}`;
      for (const p of second ? await itReviewers(tx, a.requesterId, a.managerApprovedById) : decidersNow(a.approver, a.requesterId, now)) {
        add(p, text, moved && p.id === a.approverId ? null : text);
      }
    } else {
      const t = await tx.ticket.findUnique({ where: { id: w.ticketId }, include: { requester: { select: { name: true } }, approver: withStandIn } });
      if (t?.status !== "AWAITING_APPROVAL" || !t.approver) continue;
      // The title is what an employee typed, so it stays out of the email: a link in it would look like ours.
      const mail = `${t.requester.name} asks for something new (ticket #${t.number})`;
      for (const p of decidersNow(t.approver, t.requesterId, now)) {
        add(p, mail, moved && p.id === t.approverId ? null : `${t.requester.name} asks for something new: ${t.title} (ticket #${t.number})`);
      }
    }
  }

  const list = [...people].map(([id, d]) => ({ id, ...d }));
  const notes = list.filter((p) => p.note.length).map((p) => ({ employeeId: p.id, text: `${short(p.note, 5, "; ")}. Open Approvals to decide.` }));
  if (notes.length) await tx.notification.createMany({ data: notes });
  if (!emailOn()) return;
  const url = `${appUrl(null)}/approvals`;
  const hourAgo = new Date(+now - 36e5);
  const mails: Parameters<typeof writeEmails>[1] = [];
  for (const p of list) {
    if ((await tx.email.count({ where: { employeeId: p.id, kind: "NEW_REQUEST", createdAt: { gt: hourAgo } } })) >= EMAILS_AN_HOUR) continue;
    mails.push({
      employeeId: p.id, kind: "NEW_REQUEST",
      subject: p.mail.length === 1 ? p.mail[0] : `${p.mail.length} requests are waiting for your decision`,
      body: [greet(p.name), "", ...(p.mail.length === 1 ? [`${p.mail[0]}. It's waiting for your decision.`] : ["These are waiting for your decision:", "", short(p.mail.map((l) => `- ${l}`), 50, "\n")]), "", `See the reason, and approve or deny: ${url}`].join("\n"),
    });
  }
  await writeEmails(tx, mails);
}

const short = (lines: string[], n: number, sep: string) => lines.slice(0, n).join(sep) + (lines.length > n ? `${sep}and ${lines.length - n} more` : "");
