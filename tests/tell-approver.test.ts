import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runTool } from "@/lib/agent/run-tool";
import { decide, pendingFor, waitingCount } from "@/lib/approvals";
import { createCompany, EMAIL_ISSUER } from "@/lib/auth/accounts";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { setStandIn } from "@/lib/cover";
import { isoDay, isTimeZone, modernZone, zoneOf, zoneOptions } from "@/lib/days";
import { allCompaniesDb, dbFor } from "@/lib/db";
import { applyMove } from "@/lib/jml";
import { menuCounts } from "@/lib/menu-counts";
import { EMAILS_AN_HOUR } from "@/lib/tell-approver";
import { decideTicket, ticketsToApprove } from "@/lib/tickets";

// A request reaches whoever decides it at once: in the app, by email, and as a number in the menu.

let org: { id: string; name: string }, db: ReturnType<typeof dbFor>;
let it1: CurrentUser, it2: CurrentUser, boss: CurrentUser, asker: CurrentUser;
const mine: string[] = [];
const load = async (id: string) => (await loadUser({ id }))!;
async function person(over: Record<string, unknown> = {}) {
  const id = randomUUID();
  await db.employee.create({ data: { id, email: `${id}@tell.test`, name: `Test ${id.slice(0, 6)}`, title: "Tester", location: "MAIN", role: "EMPLOYEE", departmentId: "MKT", ...over } });
  return load(id);
}
const app = (who: CurrentUser, appId: string, reason = "See http://evil.test") => runTool("request_access", { app: appId, reason }, { user: who });
const thing = (who: CurrentUser, title = "Click http://evil.test") => runTool("create_ticket", { type: "REQUEST", title, description: "A second screen", reason: "For my work", category: "HARDWARE" }, { user: who });
const notes = async (who: CurrentUser) => (await db.notification.findMany({ where: { employeeId: who.id }, orderBy: { createdAt: "asc" } })).map((n) => n.text);
const mails = (who: CurrentUser) => db.email.findMany({ where: { employeeId: who.id, kind: "NEW_REQUEST" }, orderBy: { createdAt: "asc" } });

beforeEach(async () => {
  vi.stubEnv("NODE_ENV", "development"); // emails are on, and kept here
  org = { id: randomUUID(), name: "Tell Ltd" };
  mine.push(org.id);
  await allCompaniesDb.organization.create({ data: org });
  db = dbFor(org.id);
  await db.office.create({ data: { id: "MAIN", name: "Main" } });
  await db.department.createMany({ data: [{ id: "IT", name: "IT" }, { id: "MKT", name: "Marketing" }] });
  await db.app.createMany({ data: [
    { id: "slack", name: "Slack", description: "Chat", risk: "LOW", allStaff: true },
    { id: "figma", name: "Figma", description: "Design", risk: "MEDIUM", allStaff: true },
    { id: "vault", name: "Vault", description: "Secrets", risk: "HIGH", allStaff: true },
  ] });
  it1 = await person({ role: "IT_ADMIN", departmentId: "IT", orgAdmin: true });
  it2 = await person({ role: "IT_ADMIN", departmentId: "IT" });
  boss = await person({ role: "MANAGER" });
  asker = await person({ managerId: boss.id });
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  const { wipe } = await import("../prisma/seed-globex");
  for (const id of mine) { await wipe(id); await allCompaniesDb.organization.delete({ where: { id } }); }
});

describe("the approver hears at once", () => {
  it("an app: one message and one email to the manager, without what the employee typed. Asking twice tells nobody again", async () => {
    expect((await app(asker, "figma")).outcome).toBe("PENDING_APPROVAL");
    await app(asker, "figma");
    expect(await notes(boss)).toEqual([`${asker.name} asks for Figma. Open Approvals to decide.`]);
    const [mail, ...more] = await mails(boss);
    expect(more).toEqual([]);
    expect(mail.subject).toBe(`${asker.name} asks for Figma`);
    expect(mail.body).toContain("/approvals");
    expect(mail.subject + mail.body).not.toContain("evil");
    for (const who of [asker, it1, it2]) expect(await mails(who)).toEqual([]);
  });

  it("something new: the email has the ticket's number, not its title. A problem and a low-risk app tell no approver", async () => {
    await thing(asker);
    const [mail] = await mails(boss);
    expect(mail.subject).toMatch(/ticket #1001/);
    expect(mail.subject + mail.body).not.toContain("evil");
    expect((await notes(boss))[0]).toContain("evil.test"); // shown as plain text in the app
    await app(asker, "slack");
    await runTool("create_ticket", { type: "PROBLEM", title: "VPN drops", description: "Every hour", category: "NETWORK" }, { user: asker });
    expect(await mails(boss)).toHaveLength(1);
  });

  it("a high-risk app: after the manager's yes, the IT admins hear. Not the one who gave the first yes", async () => {
    await app(asker, "vault");
    expect(await mails(it1)).toEqual([]);
    const [a] = await pendingFor(boss);
    await decide(boss, a.id, "APPROVE");
    for (const who of [it1, it2]) expect((await notes(who)).join()).toContain("asks for Vault (second approval, from IT)");
    expect(await mails(it2)).toHaveLength(1);

    const direct = await person({ managerId: it1.id });
    await app(direct, "vault");
    const b = (await pendingFor(it1)).find((x) => x.requesterId === direct.id)!;
    const before = (await mails(it1)).length;
    await decide(it1, b.id, "APPROVE");
    expect(await mails(it1)).toHaveLength(before);
    expect(await mails(it2)).toHaveLength(2);
  });

  it("a denial or a final yes tells no other approver", async () => {
    await app(asker, "vault");
    await decide(boss, (await pendingFor(boss))[0].id, "DENY", "Not needed");
    await app(asker, "figma");
    await decide(boss, (await pendingFor(boss))[0].id, "APPROVE");
    for (const who of [it1, it2]) expect(await mails(who)).toEqual([]);
  });

  it("the stand-in hears while the manager is away, and not the manager", async () => {
    const cover = await person({ role: "MANAGER" });
    const today = isoDay(new Date());
    expect((await setStandIn(it1, { employeeId: boss.id, standInId: cover.id, from: today, until: today })).ok).toBe(true);
    const quiet = (await notes(boss)).length;
    await app(asker, "figma");
    expect(await mails(cover)).toHaveLength(1);
    expect(await mails(boss)).toEqual([]);
    expect(await notes(boss)).toHaveLength(quiet);
  });

  it("a request that moves to a new manager: they get an email, and one message, not two", async () => {
    await app(asker, "figma");
    await thing(asker);
    const next = await person({ role: "MANAGER" });
    const r = await applyMove(it1, { employeeId: asker.id, title: asker.title, role: "EMPLOYEE", departmentId: "MKT", managerId: next.id, location: "MAIN" });
    expect(r).toMatchObject({ ok: true });
    const [mail, ...more] = await mails(next);
    expect(more).toEqual([]);
    expect(mail.subject).toBe("2 requests are waiting for your decision");
    expect(await notes(next)).toHaveLength(1);
  });

  it("someone who keeps asking can't fill the inbox, but every request is still in the app", async () => {
    for (let i = 0; i < EMAILS_AN_HOUR + 3; i++) await thing(asker, `Screen ${i}`);
    expect(await mails(boss)).toHaveLength(EMAILS_AN_HOUR);
    expect(await notes(boss)).toHaveLength(EMAILS_AN_HOUR + 3);
  });

  it("without a mail service: no email, and the message still comes", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await app(asker, "figma");
    expect(await mails(boss)).toEqual([]);
    expect(await notes(boss)).toHaveLength(1);
  });
});

describe("the number next to Approvals", () => {
  it("is what's on the page, for each person, and goes down when it's decided", async () => {
    await app(asker, "figma");
    await app(asker, "vault");
    await thing(asker);
    const same = async (who: CurrentUser, n: number) => {
      expect(await waitingCount(who)).toBe(n);
      expect((await pendingFor(who)).length + (await ticketsToApprove(who)).length).toBe(n);
    };
    await same(boss, 3);
    await same(it1, 0);
    await decide(boss, (await pendingFor(boss)).find((a) => a.app.name === "Vault")!.id, "APPROVE");
    await same(boss, 2);
    await same(it1, 1);
    await decideTicket(boss, (await ticketsToApprove(boss))[0].id, "APPROVE");
    await same(boss, 1);
    expect(await menuCounts(boss)).toMatchObject({ approvals: 1, tickets: 0 });
    expect(await menuCounts(it1)).toMatchObject({ approvals: 1, tickets: 1 });
    expect(await menuCounts(asker)).toMatchObject({ approvals: 0, tickets: 0 });
  });
});

describe("the time zone at sign-up", () => {
  const start = async (timeZone?: string) => {
    const email = `boss.${randomUUID().slice(0, 8)}@newzone.test`;
    const made = await createCompany({ issuer: EMAIL_ISSUER, subject: email, email, emailVerified: true, name: "" }, { company: "Zone Co", name: "Boss One", title: "IT Head", office: "Pune", timeZone });
    if ("error" in made) throw new Error(made.error);
    const user = await load(made.session.employeeId!);
    mine.push(user.org.id);
    return user;
  };
  it("is the one they came with, and UTC without one", async () => {
    const user = await start("Asia/Kolkata");
    expect(await zoneOf(dbFor(user.org.id))).toBe("Asia/Kolkata");
    expect(user.org.timeZone).toBe("Asia/Kolkata");
    expect(await zoneOf(dbFor((await start()).org.id))).toBe("UTC");
  });
  it("knows the old names some browsers use, and offers each place once", () => {
    expect(modernZone("Asia/Calcutta")).toBe("Asia/Kolkata");
    const all = zoneOptions("Asia/Kolkata").map((z) => z.value);
    expect(all.filter((z) => /Kolkata|Calcutta/.test(z))).toEqual(["Asia/Kolkata"]);
    expect(new Set(all).size).toBe(all.length);
    expect(all.every(isTimeZone)).toBe(true);
  });
});
