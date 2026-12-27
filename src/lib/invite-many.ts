// Inviting everyone, or a department, at once. One link at a time is createInvite() in auth/accounts.ts.

import type { CurrentUser } from "@/lib/auth/load-user";
import { change, refuse, type Result } from "@/lib/change";
import { DAY_MS } from "@/lib/days";
import { dbFor, everyRow, type OrgTx } from "@/lib/db";
import { emailOn, inviteEmail, writeEmails } from "@/lib/email";
import { canOpenPage } from "@/lib/permissions";

// A new company could upload strangers and have us email them all, so there's a limit for each company.
const perDay = () => Number(process.env.INVITES_PER_DAY) || 1000;
const inDepartment = (departmentId: string | null) => (departmentId ? { departmentId } : {});

/** Works here, hasn't signed in yet, and isn't holding a link that still works. */
async function toInvite(c: OrgTx, actor: Pick<CurrentUser, "orgAdmin">, departmentId: string | null, now = new Date()) {
  const [people, onTheWay] = await Promise.all([
    everyRow((p) => c.employee.findMany({
      where: { active: true, account: { is: null }, ...inDepartment(departmentId), ...(actor.orgAdmin ? {} : { orgAdmin: false }), OR: [{ invite: { is: null } }, { invite: { is: { expiresAt: { lte: now } } } }] },
      select: { id: true, name: true, email: true, departmentId: true }, orderBy: [{ name: "asc" }, { id: "asc" }], ...p,
    })),
    everyRow((p) => c.email.findMany({ where: { kind: { in: ["INVITE", "INVITE_REMINDER"] }, status: { in: ["WAITING", "SENDING"] } }, select: { employeeId: true }, orderBy: { id: "asc" }, ...p })),
  ]);
  const waiting = new Set(onTheWay.map((e) => e.employeeId));
  return people.filter((p) => !waiting.has(p.id));
}

/** For the page: how many people each choice reaches, and how far along everyone is. */
export async function inviteOverview(user: CurrentUser) {
  const db = dbFor(user.org.id);
  const now = new Date();
  const [people, canSignIn, invited, departments, everyone] = await Promise.all([
    db.employee.count({ where: { active: true } }),
    db.account.count({ where: { employee: { is: { active: true } } } }),
    db.invite.count({ where: { expiresAt: { gt: now }, employee: { is: { active: true, account: { is: null } } } } }),
    db.department.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    toInvite(db, user, null, now),
  ]);
  return {
    people, canSignIn, invited,
    choices: [{ id: null, name: "Everyone", n: everyone.length }, ...departments.map((d) => ({ id: d.id, name: d.name, n: everyone.filter((p) => p.departmentId === d.id).length }))],
  };
}

export const inviteMany = (actor: CurrentUser, input: { departmentId: string | null }): Promise<Result> =>
  change(actor, "invite_many", input, { notAllowed: canOpenPage(actor, "people") ? null : "Only IT admins and company admins can invite people.", timeoutMs: 60_000 }, async (tx) => {
    if (!emailOn()) refuse("Emails can't be sent yet. Until a mail service is connected, make a link on each person's page.");
    const dept = input.departmentId ? ((await tx.department.findFirst({ where: { id: input.departmentId } })) ?? refuse("That department doesn't exist.")) : null;
    const people = await toInvite(tx, actor, input.departmentId);
    if (!people.length) refuse("Everyone there has already signed in, or has a link that still works.");
    const today = await tx.email.count({ where: { kind: "INVITE", createdAt: { gt: new Date(Date.now() - DAY_MS) } } });
    const room = Math.max(0, perDay() - today);
    if (!room) refuse(`You can invite ${perDay()} people a day. Invite the rest tomorrow.`);
    const now = people.slice(0, room);
    await writeEmails(tx, now.map((p) => ({ employeeId: p.id, kind: "INVITE" as const, askedById: actor.id, ...inviteEmail(actor.org.name, p, actor.name) })));
    const rest = people.length - now.length;
    return `Inviting ${now.length} ${now.length === 1 ? "person" : "people"}${dept ? ` in ${dept.name}` : ""}.${rest ? ` ${rest} more are over today's limit: invite them tomorrow.` : ""}`;
  });
