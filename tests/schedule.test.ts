import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInvite, readInvite, resetSignIn, signInWith, EMAIL_ISSUER } from "@/lib/auth/accounts";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { addDays, isoDay, localTime, readDay } from "@/lib/days";
import { DEFAULT_HOURS, makeHours, workingDaysBetween } from "@/lib/work-time";
import { allCompaniesDb, dbFor } from "@/lib/db";
import { deliverEmails, emailOn, type Sender } from "@/lib/email";
import { inviteMany, inviteOverview } from "@/lib/invite-many";
import { runDates } from "@/lib/jobs/dates";
import { remindInvited, remindWaiting } from "@/lib/jobs/reminders";
import { JOBS } from "@/lib/jobs/names";
import { runJob, tick } from "@/lib/jobs/runner";
import { applyJoin, applyLastDay, applyLeave, applyMove, hrSync, planJoin, type JoinInput } from "@/lib/jml";
import { makeHrKey, removeOffice, setTimeZone } from "@/lib/settings";
import { setStandIn } from "@/lib/cover";
import { POST } from "@/app/api/hr-webhook/route";

// Stage 5. Each test has a company of its own, so the jobs can't touch the people other tests count on.

type Org = { id: string; name: string };
let org: Org, db: ReturnType<typeof dbFor>, admin: CurrentUser, boss: CurrentUser;
const mine: string[] = [];
const DAY = 864e5;
const inDays = (n: number) => isoDay(new Date(Date.now() + n * DAY));
const load = async (id: string) => (await loadUser({ id }))!;
const at = (iso: string) => new Date(iso);

async function person(over: Record<string, unknown> = {}) {
  const id = randomUUID();
  await db.employee.create({ data: { id, email: `${id}@five.test`, name: `Test ${id.slice(0, 6)}`, title: "Tester", location: "MAIN", role: "EMPLOYEE", departmentId: "MKT", ...over } });
  return load(id);
}
beforeEach(async () => {
  vi.stubEnv("NODE_ENV", "development"); // emails are on, and kept here
  org = { id: randomUUID(), name: "Five Ltd" };
  mine.push(org.id);
  await allCompaniesDb.organization.create({ data: org });
  db = dbFor(org.id);
  await db.office.createMany({ data: [{ id: "MAIN", name: "Main" }, { id: "ANNEX", name: "Annex" }] });
  await db.department.createMany({ data: [{ id: "IT", name: "IT" }, { id: "MKT", name: "Marketing" }, { id: "ENG", name: "Engineering" }] });
  await db.app.createMany({ data: [{ id: "slack", name: "Slack", description: "Chat", risk: "LOW", allStaff: true }, { id: "figma", name: "Figma", description: "Design", risk: "MEDIUM", allStaff: true }] });
  admin = await person({ role: "IT_ADMIN", departmentId: "IT", orgAdmin: true });
  await person({ role: "IT_ADMIN", departmentId: "IT" });
  boss = await person({ role: "MANAGER" });
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  const { wipe } = await import("../prisma/seed-globex");
  for (const id of mine) { await wipe(id); await allCompaniesDb.organization.delete({ where: { id } }); }
});

const joiner = (over: Partial<JoinInput> = {}): JoinInput => ({ name: "Asha Rao", email: `asha.${randomUUID().slice(0, 8)}@five.test`, title: "Designer", role: "EMPLOYEE", departmentId: "MKT", managerId: boss.id, location: "MAIN", ...over });
const plan = async (over: Partial<JoinInput> = {}) => {
  const input = joiner({ startsOn: inDays(10), ...over });
  const r = await applyJoin(admin, input);
  expect(r).toMatchObject({ ok: true });
  return { id: r.employeeId!, input };
};
const get = (id: string) => db.employee.findUniqueOrThrow({ where: { id }, include: { grants: true, roleHistory: true } });
const notes = async (id: string) => (await db.notification.findMany({ where: { employeeId: id }, orderBy: { createdAt: "asc" } })).map((n) => n.text);
/** As if the first or last day had come: the dates move, not the clock. */
const setDates = (id: string, data: { startsOn?: Date; endsOn?: Date }) => db.employee.update({ where: { id }, data });
const ago = (n: number) => readDay(inDays(-n))!;

describe("days", () => {
  it("knows which day it is where the company is", () => {
    const now = at("2027-01-05T20:00:00Z");
    expect(isoDay(localTime("UTC", now).today)).toBe("2027-01-05");
    expect(localTime("Asia/Kolkata", now)).toMatchObject({ hour: 1 });
    expect(isoDay(localTime("Asia/Kolkata", now).today)).toBe("2027-01-06");
    expect(isoDay(localTime("America/Los_Angeles", at("2027-01-06T02:00:00Z")).today)).toBe("2027-01-05");
    expect(localTime("UTC", at("2027-01-05T00:10:00Z")).hour).toBe(0);
  });
  it("counts working days, and refuses days that don't exist", () => {
    const week = makeHours(DEFAULT_HOURS);
    expect(workingDaysBetween(week, at("2027-01-01"), at("2027-01-04"))).toBe(1); // Friday to Monday
    expect(workingDaysBetween(week, at("2027-01-04"), at("2027-01-06"))).toBe(2);
    expect(readDay("2027-02-30")).toBeNull();
    expect(readDay("tomorrow")).toBeNull();
  });
});

describe("a first day in the future", () => {
  it("until then: no sign-in, no apps, not an approver, no invite. IT gets the laptop ticket and the manager is told", async () => {
    const { id, input } = await plan();
    const p = await get(id);
    expect(p).toMatchObject({ active: false, grants: [], roleHistory: [] });
    expect(await loadUser({ id })).toBeNull();
    expect((await createInvite(admin, id)).message).toMatch(/starts on .* invite them from that day/);
    expect(await db.ticket.findMany()).toMatchObject([{ title: "New joiner: prepare a laptop for Asha Rao", description: expect.stringContaining(input.email) }]);
    expect((await notes(boss.id)).join()).toMatch(/Asha Rao joins your team as Designer on/);
    await runDates(org);
    expect((await get(id)).active).toBe(false);
  });

  it("on the day: active, starter apps, history, told once, and one laptop ticket in all", async () => {
    const { id } = await plan();
    await setDates(id, { startsOn: ago(0) });
    await runDates(org);
    await runDates(org);
    const p = await get(id);
    expect(p).toMatchObject({ active: true, startsOn: null });
    expect(p.grants.map((g) => g.appId)).toEqual(["slack"]);
    expect(p.roleHistory).toMatchObject([{ event: "JOINED", source: "SCHEDULE", changedById: null }]);
    expect(await db.ticket.count()).toBe(1);
    expect((await notes(id)).length).toBe(1);
    expect((await notes(admin.id)).filter((t) => /Asha Rao started, and can now sign in/.test(t))).toHaveLength(1);
    expect(await db.auditLog.findMany({ where: { action: "jml_join:schedule" } })).toMatchObject([{ outcome: "SUCCESS", actorId: id }]);
  });

  it("a day missed while the server was off is caught up", async () => {
    const { id } = await plan();
    await setDates(id, { startsOn: ago(4) });
    await runDates(org);
    expect((await get(id)).active).toBe(true);
  });

  it("follows the company's time zone", async () => {
    const { id } = await plan();
    await setDates(id, { startsOn: at("2027-01-06") });
    vi.useFakeTimers({ toFake: ["Date"], now: at("2027-01-05T20:00:00Z") });
    try {
      await runDates(org);
      expect((await get(id)).active).toBe(false);
      expect((await setTimeZone(admin, "Asia/Kolkata")).ok).toBe(true); // already the 6th there
      await runDates(org);
      expect((await get(id)).active).toBe(true);
    } finally { vi.useRealTimers(); }
    expect((await setTimeZone(admin, "Mars/Olympus")).ok).toBe(false);
    expect((await setTimeZone(boss, "UTC")).ok).toBe(false);
  });

  it("the plan can change: a new date updates the laptop ticket instead of opening a second one", async () => {
    const { id, input } = await plan();
    const r = await applyJoin(admin, { ...input, rejoinId: id, title: "Lead Designer", startsOn: inDays(20) });
    expect(r.changes.join()).toMatch(/replaces the earlier start date.*Update IT's laptop ticket/);
    expect(await get(id)).toMatchObject({ active: false, title: "Lead Designer", startsOn: readDay(inDays(20)) });
    expect(await db.ticket.findMany()).toMatchObject([{ description: expect.stringContaining("Lead Designer") }]);
    // Clearing the date lets them start now.
    await applyJoin(admin, { ...input, rejoinId: id, startsOn: null });
    expect(await get(id)).toMatchObject({ active: true, startsOn: null });
    expect(await db.ticket.count()).toBe(1);
  });

  it("they don't come after all: the laptop ticket closes, and they never count as someone who left", async () => {
    const { id } = await plan();
    const r = await applyLeave(admin, { employeeId: id });
    expect(r).toMatchObject({ ok: true });
    expect(await get(id)).toMatchObject({ active: false, startsOn: null, roleHistory: [{ event: "CANCELLED" }] });
    expect(await db.ticket.findFirst()).toMatchObject({ status: "CLOSED", closedAs: "NOT_NEEDED" });
    expect((await notes(boss.id)).at(-1)).toMatch(/isn't joining your team after all/);
    await runDates(org);
    expect((await get(id)).active).toBe(false);
  });

  it("their manager leaves first: they move to the manager above, or start without one if that person can't approve", async () => {
    const top = await person({ role: "MANAGER" });
    await db.employee.update({ where: { id: boss.id }, data: { managerId: top.id } });
    const { id } = await plan();
    await applyLeave(admin, { employeeId: boss.id });
    expect((await get(id)).managerId).toBe(top.id);
    await db.employee.update({ where: { id: top.id }, data: { role: "EMPLOYEE" } });
    await setDates(id, { startsOn: ago(0) });
    await runDates(org);
    expect(await get(id)).toMatchObject({ active: true, managerId: null });
  });

  it("wrong dates are refused, and their office can't be removed before they come", async () => {
    expect((await planJoin(db, admin, joiner({ startsOn: "2027-02-30" }))).errors.join()).toMatch(/real date/);
    expect((await planJoin(db, admin, joiner({ startsOn: inDays(800) }))).errors.join()).toMatch(/more than a year/);
    expect((await planJoin(db, admin, joiner({ startsOn: inDays(10), endsOn: inDays(5) }))).errors.join()).toMatch(/before the first day/);
    const { input } = await plan({ location: "ANNEX" });
    expect((await removeOffice(admin, "ANNEX")).ok).toBe(false);
    expect((await planJoin(db, admin, joiner({ email: input.email }))).errors.join()).toMatch(/is set to start on/);
    expect((await applyJoin(boss, joiner({ startsOn: inDays(3) }))).ok).toBe(false);
  });

  it("someone who left can come back on a later day, with their history", async () => {
    const p = await person();
    await db.roleHistory.create({ data: { employeeId: p.id, event: "JOINED", source: "PEOPLE_PAGE" } });
    await applyLeave(admin, { employeeId: p.id });
    await applyJoin(admin, joiner({ name: p.name, email: p.email, rejoinId: p.id, startsOn: inDays(5) }));
    expect(await loadUser({ id: p.id })).toBeNull();
    await setDates(p.id, { startsOn: ago(0) });
    await runDates(org);
    expect((await get(p.id)).roleHistory.map((h) => h.event).sort()).toEqual(["JOINED", "LEFT", "REJOINED"]);
  });
});

describe("a last day", () => {
  it("they work through that day, then lose everything by themselves, and nobody told them early", async () => {
    const p = await person({ managerId: boss.id });
    await db.grant.create({ data: { employeeId: p.id, appId: "slack", source: "SEED" } });
    await db.account.create({ data: { employeeId: p.id, issuer: EMAIL_ISSUER, subject: p.id, email: p.email } });
    expect((await applyLastDay(admin, { employeeId: p.id, endsOn: inDays(3) })).ok).toBe(true);
    expect(await notes(p.id)).toEqual([]);
    await setDates(p.id, { endsOn: ago(0) });
    await runDates(org);
    expect((await get(p.id)).active).toBe(true); // the last day itself still counts
    expect((await notes(admin.id)).join()).not.toMatch(/couldn't be done/);
    await setDates(p.id, { endsOn: ago(1) });
    await runDates(org);
    expect(await get(p.id)).toMatchObject({ active: false, endsOn: null, grants: [], roleHistory: [{ event: "LEFT", source: "SCHEDULE" }] });
    expect(await signInWith({ issuer: EMAIL_ISSUER, subject: p.id, email: p.email, emailVerified: true, name: p.name })).toBeNull();
    expect(await db.auditLog.count({ where: { action: "jml_leave:schedule", outcome: "SUCCESS" } })).toBe(1);
  });

  it("can be moved or removed, and then nothing happens on the old day", async () => {
    const p = await person();
    await applyLastDay(admin, { employeeId: p.id, endsOn: inDays(3) });
    await applyLastDay(admin, { employeeId: p.id, endsOn: null });
    await runDates(org);
    expect(await get(p.id)).toMatchObject({ active: true, endsOn: null });
    expect((await applyLastDay(admin, { employeeId: p.id, endsOn: null })).ok).toBe(false);
  });

  it("who may set it, and for whom", async () => {
    const p = await person();
    const it2 = await load((await db.employee.findFirstOrThrow({ where: { role: "IT_ADMIN", orgAdmin: false } })).id);
    expect((await applyLastDay(boss, { employeeId: p.id, endsOn: inDays(3) })).ok).toBe(false);
    expect((await applyLastDay(admin, { employeeId: admin.id, endsOn: inDays(3) })).message).toMatch(/your own last day/);
    expect((await applyLastDay(it2, { employeeId: admin.id, endsOn: inDays(3) })).message).toMatch(/Only another company admin/);
    expect((await applyLastDay(hrSync(org), { employeeId: admin.id, endsOn: inDays(3) })).message).toMatch(/last company admin/);
    expect((await applyLastDay(admin, { employeeId: p.id, endsOn: inDays(-3) })).message).toMatch(/in the past/);
  });

  it("if they became the last IT admin since, they stay, and the others hear once a day. It isn't tried in the audit log", async () => {
    const it2 = await db.employee.findFirstOrThrow({ where: { role: "IT_ADMIN", orgAdmin: false } });
    await setDates(it2.id, { endsOn: ago(1) });
    await db.employee.update({ where: { id: admin.id }, data: { role: "MANAGER" } }); // still a company admin
    await runDates(org);
    await runDates(org);
    expect((await get(it2.id)).active).toBe(true);
    expect((await notes(admin.id)).filter((t) => /couldn't be done: This is the last IT admin/.test(t))).toHaveLength(1);
    expect(await db.auditLog.count({ where: { action: "jml_leave:schedule" } })).toBe(0);
    await runDates(org, new Date(Date.now() + DAY));
    expect((await notes(admin.id)).filter((t) => /couldn't be done/.test(t))).toHaveLength(2);
  });

  it("the admins get a week's notice, once for each date, by email too. The person doesn't", async () => {
    const p = await person();
    await setDates(p.id, { endsOn: readDay(inDays(5))! });
    await runDates(org);
    await runDates(org);
    expect((await notes(admin.id)).filter((t) => t.includes("last day is"))).toHaveLength(1);
    expect(await db.email.count({ where: { kind: "LAST_DAY", employeeId: admin.id } })).toBe(1);
    expect([await notes(p.id), await notes(boss.id)]).toEqual([[], []]);
    await setDates(p.id, { endsOn: readDay(inDays(6))! });
    await runDates(org);
    expect((await notes(admin.id)).filter((t) => t.includes("last day is"))).toHaveLength(2);
  });

  it("one person's trouble doesn't stop the next", async () => {
    const [a, b] = [await person({ name: "Aaa" }), await person({ name: "Bbb" })];
    await setDates(a.id, { endsOn: ago(3) });
    await setDates(b.id, { endsOn: ago(1) });
    await db.employee.update({ where: { id: a.id }, data: { orgAdmin: true } });
    await db.employee.update({ where: { id: admin.id }, data: { orgAdmin: false } });
    await runDates(org);
    expect([(await get(a.id)).active, (await get(b.id)).active]).toEqual([true, false]);
  });
});

describe("the HR system can send dates", () => {
  const send = async (key: string, body: object) => {
    const r = await POST(new Request("http://localhost/api/hr-webhook", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ eventId: randomUUID(), ...body }) }));
    return { status: r.status, body: await r.json() };
  };
  it("a joiner with a first day, a change to it, and a leaver with a last day", async () => {
    const { key } = await makeHrKey(admin);
    const hire = { event: "employee.joined", name: "Omar Ali", email: "omar@five.test", title: "Writer", department: "MKT", location: "MAIN", managerEmail: boss.email };
    expect((await send(key!, { ...hire, startDate: inDays(9) })).status).toBe(200);
    expect((await send(key!, { ...hire, startDate: inDays(12) })).status).toBe(200); // sent again with a new date
    expect((await send(key!, { event: "employee.role_changed", email: "omar@five.test", title: "Editor" })).status).toBe(200);
    const omar = await db.employee.findFirstOrThrow({ where: { email: "omar@five.test" } });
    expect(omar).toMatchObject({ active: false, title: "Editor", startsOn: readDay(inDays(12)) });
    expect((await send(key!, { ...hire, role: "IT_ADMIN", department: "IT", startDate: inDays(12) })).status).toBe(422);

    const p = await person();
    expect((await send(key!, { event: "employee.left", email: p.email, lastDay: inDays(4) })).status).toBe(200);
    expect(await get(p.id)).toMatchObject({ active: true, endsOn: readDay(inDays(4)) });
    expect((await send(key!, { event: "employee.left", email: p.email, lastDay: inDays(-1) })).status).toBe(200);
    expect((await get(p.id)).active).toBe(false);
    expect((await send(key!, { event: "employee.left", email: p.email, lastDay: "soon" })).status).toBe(400);
  });
  it("a move for someone who hasn't started is refused on the normal path", async () => {
    const { id } = await plan();
    expect((await applyMove(admin, { employeeId: id, title: "X X", role: "EMPLOYEE", departmentId: "ENG", managerId: null })).message).toMatch(/hasn't started yet/);
  });
});

describe("reminders about waiting requests", () => {
  const MON = at("2027-01-04T10:00:00Z");
  const later = (n: number) => addDays(MON, n);
  const ask = async (over: Record<string, unknown> = {}) => {
    const p = await person({ managerId: boss.id });
    const a = await db.approval.create({ data: { requesterId: p.id, approverId: boss.id, appId: "figma", reason: "http://evil.test", createdAt: MON, ...over } });
    return { p, a };
  };
  const reminded = async (id: string) => (await notes(id)).filter((t) => t.includes("waiting for your decision"));

  it("after two working days, in one message for everything, and by email without what the employee typed", async () => {
    await ask();
    const { p } = await ask();
    await db.ticket.create({ data: { number: 1001, title: "Click http://evil.test", description: "x", category: "HARDWARE", priority: "LOW", status: "AWAITING_APPROVAL", requesterId: p.id, approverId: boss.id, createdAt: MON } });
    await remindWaiting(org, later(1));
    expect(await reminded(boss.id)).toEqual([]);
    await remindWaiting(org, later(2));
    await remindWaiting(org, later(2));
    expect(await reminded(boss.id)).toHaveLength(1);
    expect((await reminded(boss.id))[0]).toMatch(/^3 requests are waiting/);
    const [mail, ...more] = await db.email.findMany({ where: { kind: "WAITING_REQUESTS" } });
    expect(more).toEqual([]);
    expect(mail.body).toContain("ticket #1001");
    expect(mail.subject + mail.body).not.toContain("evil");
  });

  it("not at night, not at the weekend, in the company's own time", async () => {
    await ask();
    await remindWaiting(org, at("2027-01-07T03:00:00Z"));
    await remindWaiting(org, at("2027-01-09T10:00:00Z")); // Saturday
    expect(await reminded(boss.id)).toEqual([]);
    await setTimeZone(admin, "Asia/Kolkata");
    await remindWaiting(org, at("2027-01-07T04:00:00Z")); // 9:30 there
    expect(await reminded(boss.id)).toHaveLength(1);
  });

  it("three times at most, then the IT admins hear about it, once", async () => {
    await ask();
    for (let d = 1; d < 40; d++) await remindWaiting(org, later(d));
    expect(await reminded(boss.id)).toHaveLength(3);
    expect((await notes(admin.id)).filter((t) => /Still not decided after 3 reminders/.test(t))).toHaveLength(1);
  });

  it("goes to the stand-in while they're away, to IT for the second step, and stops once decided", async () => {
    const cover = await person({ role: "MANAGER" });
    vi.useFakeTimers({ toFake: ["Date"], now: MON });
    try { expect((await setStandIn(admin, { employeeId: boss.id, standInId: cover.id, from: "2027-01-04", until: "2027-01-08" })).ok).toBe(true); } finally { vi.useRealTimers(); }
    await ask();
    const { a: high } = await ask({ needsItReview: true, managerApprovedAt: MON, managerApprovedById: boss.id });
    const { a: done } = await ask();
    await db.approval.update({ where: { id: done.id }, data: { status: "APPROVED" } });
    await remindWaiting(org, later(2));
    expect(await reminded(boss.id)).toEqual([]);
    expect((await reminded(cover.id))[0]).toMatch(/^1 request is/);
    expect((await reminded(admin.id))[0]).toMatch(/IT review/);
    expect(await db.reminder.count({ where: { key: { contains: high.id } } })).toBe(1);
  });
});

describe("inviting many people", () => {
  const link = (text: string) => /\/invite\/([\w-]+)/.exec(text)![1];
  const box = () => {
    const out: { to: string; subject: string; text: string }[] = [];
    const send: Sender = async (m) => { out.push(m); return "SENT"; };
    return { out, send };
  };

  it("a department, or everyone. Twice doesn't invite twice, and people with a link or an account are left out", async () => {
    const [a, b] = [await person(), await person({ departmentId: "ENG" })];
    const c = await person();
    await createInvite(admin, c.id);
    const { id: coming } = await plan();
    expect((await inviteOverview(admin)).choices.find((x) => x.id === "ENG")?.n).toBe(1);
    expect((await inviteMany(admin, { departmentId: "ENG" })).message).toBe("Inviting 1 person in Engineering.");
    expect((await inviteMany(admin, { departmentId: "ENG" })).ok).toBe(false);
    expect((await inviteMany(admin, { departmentId: null })).ok).toBe(true);
    const to = (await db.email.findMany()).map((e) => e.employeeId);
    expect(to).toEqual(expect.arrayContaining([a.id, b.id, boss.id]));
    expect(to).not.toContain(c.id);
    expect(to).not.toContain(coming);
    expect(new Set(to).size).toBe(to.length);
  });

  it("each email has its own working link, and the link is in no table", async () => {
    const p = await person({ departmentId: "ENG" });
    await inviteMany(admin, { departmentId: "ENG" });
    const { out, send } = box();
    await deliverEmails(org, new Date(), send);
    await deliverEmails(org, new Date(), send);
    expect(out).toHaveLength(1);
    expect(out[0].to).toBe(p.email);
    const token = link(out[0].text);
    expect(await readInvite(token)).toMatchObject({ email: p.email, company: "Five Ltd" });
    expect(JSON.stringify([await db.email.findMany(), await db.invite.findMany(), await db.auditLog.findMany()])).not.toContain(token);
  });

  it("who may: not a manager, not an IT admin for a company admin, and nobody past the day's limit", async () => {
    expect((await inviteMany(boss, { departmentId: null })).ok).toBe(false);
    const it2 = await load((await db.employee.findFirstOrThrow({ where: { role: "IT_ADMIN", orgAdmin: false } })).id);
    vi.stubEnv("INVITES_PER_DAY", "2");
    expect((await inviteMany(it2, { departmentId: null })).ok).toBe(true);
    expect((await db.email.findMany()).map((e) => e.employeeId)).not.toContain(admin.id);
    await person();
    expect((await inviteMany(admin, { departmentId: null })).message).toMatch(/2 people a day/);
  });

  it("someone made a company admin before the email went out isn't invited by an IT admin's request", async () => {
    const it2 = await load((await db.employee.findFirstOrThrow({ where: { role: "IT_ADMIN", orgAdmin: false } })).id);
    const p = await person({ departmentId: "ENG" });
    await inviteMany(it2, { departmentId: "ENG" });
    await db.employee.update({ where: { id: p.id }, data: { orgAdmin: true } });
    const { out, send } = box();
    await deliverEmails(org, new Date(), send);
    expect(out).toEqual([]);
    expect(await db.invite.count({ where: { employeeId: p.id } })).toBe(0);
  });

  it("reminds twice, three days apart, each with a new link. Then it stops", async () => {
    const p = await person({ departmentId: "ENG" });
    await inviteMany(admin, { departmentId: "ENG" });
    const { out, send } = box();
    const start = at("2030-01-07T10:00:00Z"); // a Monday
    await deliverEmails(org, start, send);
    await db.email.updateMany({ data: { createdAt: start, nextTryAt: start } });
    for (let d = 1; d < 30; d++) {
      await remindInvited(org, addDays(start, d));
      await db.email.updateMany({ where: { status: "WAITING" }, data: { nextTryAt: addDays(start, d), createdAt: addDays(start, d) } });
      await deliverEmails(org, addDays(start, d), send);
    }
    expect(out.map((m) => m.subject.startsWith("Reminder"))).toEqual([false, true, true]);
    expect(new Set(out.map((m) => link(m.text))).size).toBe(3);
    expect(out.every((m) => m.to === p.email)).toBe(true);
  });

  it("no reminder once an admin reset the sign-in, made a link by hand, or they joined", async () => {
    const start = at("2030-01-07T10:00:00Z");
    const [reset, byHand, joined] = [await person({ departmentId: "ENG" }), await person({ departmentId: "ENG" }), await person({ departmentId: "ENG" })];
    await inviteMany(admin, { departmentId: "ENG" });
    await db.email.updateMany({ data: { nextTryAt: start } });
    await deliverEmails(org, start, box().send);
    await resetSignIn(admin, reset.id);
    await createInvite(admin, byHand.id);
    await db.account.create({ data: { employeeId: joined.id, issuer: EMAIL_ISSUER, subject: joined.id, email: joined.email } });
    await remindInvited(org, addDays(start, 4));
    expect(await db.email.count({ where: { kind: "INVITE_REMINDER" } })).toBe(0);
  });

  it("without a mail service in a live app: says so, and writes nothing", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(emailOn()).toBe(false);
    await person();
    expect((await inviteMany(admin, { departmentId: null })).message).toMatch(/Emails can't be sent yet/);
    expect(await db.email.count()).toBe(0);
  });
});

describe("sending emails", () => {
  const queue = async () => {
    const p = await person();
    const e = await db.email.create({ data: { employeeId: p.id, kind: "LAST_DAY", subject: "Hi", body: "Hi" } });
    return { p, state: () => db.email.findUniqueOrThrow({ where: { id: e.id } }) };
  };
  it("tries again later, and gives up after six tries", async () => {
    const { state } = await queue();
    const broken = vi.fn<Sender>(async () => { throw new Error("mail service down"); });
    let now = new Date();
    await deliverEmails(org, now, broken);
    await deliverEmails(org, now, broken); // too soon
    expect(broken).toHaveBeenCalledTimes(1);
    expect((await state()).status).toBe("WAITING");
    for (let i = 0; i < 20; i++) await deliverEmails(org, (now = new Date(+now + 3 * 36e5)), broken);
    expect(broken).toHaveBeenCalledTimes(6);
    expect((await state()).status).toBe("FAILED");
  });
  it("two servers at once send it once", async () => {
    await queue();
    const send = vi.fn<Sender>(async () => "SENT");
    await Promise.all([deliverEmails(org, new Date(), send), deliverEmails(org, new Date(), send)]);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("goes to the address they have now, and not to someone who has left", async () => {
    const { p } = await queue();
    const { p: gone, state } = await queue();
    await db.employee.update({ where: { id: p.id }, data: { email: "new@five.test" } });
    await applyLeave(admin, { employeeId: gone.id });
    const send = vi.fn<Sender>(async () => "SENT");
    await deliverEmails(org, new Date(), send);
    expect(send.mock.calls.map(([m]) => m.to)).toEqual(["new@five.test"]);
    expect((await state()).status).toBe("DROPPED");
  });
  it("one cut off in the middle isn't sent a second time, and old ones are deleted", async () => {
    const { state } = await queue();
    await db.email.updateMany({ data: { status: "SENDING", nextTryAt: new Date(Date.now() - 1000) } });
    const send = vi.fn<Sender>(async () => "SENT");
    await deliverEmails(org, new Date(), send);
    expect(send).not.toHaveBeenCalled();
    expect(await state()).toMatchObject({ status: "FAILED", problem: expect.stringMatching(/may or may not/) });
    await deliverEmails(org, addDays(new Date(), 100), send);
    expect(await db.email.count()).toBe(0);
  });
});

describe("the job runner", () => {
  it("runs when due, once, whoever asks, and again after a while", async () => {
    const work = vi.fn(async () => {});
    const now = new Date();
    const ran = await Promise.all([runJob(org, "DATES", now, work), runJob(org, "DATES", now, work)]);
    expect(ran.filter(Boolean)).toHaveLength(1);
    expect(await runJob(org, "DATES", new Date(+now + 60_000), work)).toBe(false);
    expect(await runJob(org, "DATES", new Date(+now + 5 * 60_000), work)).toBe(true);
    expect(work).toHaveBeenCalledTimes(2);
  });
  it("a run that fails is written down and tried again. One that never came back is taken over", async () => {
    const now = new Date();
    await runJob(org, "DATES", now, async () => { throw new Error("secret detail"); });
    const row = () => db.job.findFirstOrThrow({ where: { name: "DATES" } });
    expect((await row()).problem).toMatch(/didn't finish/);
    await db.job.updateMany({ data: { runningUntil: new Date(+now + 9e5), nextRunAt: now } });
    const work = vi.fn(async () => {});
    expect(await runJob(org, "DATES", new Date(+now + 6e4), work)).toBe(false);
    expect(await runJob(org, "DATES", new Date(+now + 9e5), work)).toBe(true);
    expect(await row()).toMatchObject({ problem: null, runningUntil: null });
  });
  it("one tick does every company's jobs", async () => {
    // The others in this database get jobs that aren't due, so this test leaves them alone.
    const far = addDays(new Date(), 3000);
    const others = (await allCompaniesDb.organization.findMany()).filter((o) => o.id !== org.id);
    for (const o of others) for (const name of Object.keys(JOBS)) await dbFor(o.id).job.create({ data: { name, nextRunAt: far } }).catch(() => dbFor(o.id).job.updateMany({ where: { name }, data: { nextRunAt: far } }));
    const p = await person();
    await setDates(p.id, { endsOn: ago(1) });
    await tick();
    expect((await get(p.id)).active).toBe(false);
    expect(await db.job.count()).toBe(Object.keys(JOBS).length);
    for (const o of others) await dbFor(o.id).job.deleteMany({ where: { nextRunAt: far } });
  }, 60_000); // goes through every company the other tests made
});
