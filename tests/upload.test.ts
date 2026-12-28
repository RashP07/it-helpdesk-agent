import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runTool } from "@/lib/agent/run-tool";
import { createCompany } from "@/lib/auth/accounts";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { dbFor } from "@/lib/db";
import { applyLeave } from "@/lib/jml";
import { applyAccess, planAccess } from "@/lib/upload/access";
import { guessMapping, type Kind } from "@/lib/upload/columns";
import { applyDevices, planDevices, removeDevice, saveDevice } from "@/lib/upload/devices";
import { dismissFixes, fixManagers, fixOwners } from "@/lib/upload/fix";
import { applyPeople, planPeople } from "@/lib/upload/people";
import { readSheet } from "@/lib/upload/read";
import type { Input, Options } from "@/lib/upload/shared";

// Stage 3B.2 and 3B.3. Every test gets a new company, as a real customer would have it.

let boss: CurrentUser;
let db: ReturnType<typeof dbFor>;
const load = async (id: string) => (await loadUser({ id }))!;
const at = (name: string) => `${name}@new.test`;

beforeEach(async () => {
  vi.stubEnv("NODE_ENV", "development"); // emails are kept here only in development
  const email = `${randomUUID()}@new.test`;
  const made = await createCompany({ issuer: "email", subject: email, email, emailVerified: true, name: "" }, { company: "New Co", name: "Boss One", title: "IT Head", office: "Pune" });
  vi.unstubAllEnvs();
  if ("error" in made) throw new Error(made.error);
  boss = await load(made.session.employeeId!);
  db = dbFor(boss.org.id);
});

function input(kind: Kind, csv: string, options: Partial<Options> = {}): Input {
  const { header, rows } = readSheet(new TextEncoder().encode(csv));
  return { fileName: "list.csv", rows, mapping: guessMapping(kind, header), options: { answers: {}, byName: false, dates: null, ...options } };
}
const PLAN = { people: planPeople, devices: planDevices, access: planAccess };
const APPLY = { people: applyPeople, devices: applyDevices, access: applyAccess };
async function upload<K extends Kind>(kind: K, csv: string, options: Partial<Options> = {}, actor = boss) {
  const i = input(kind, csv, options);
  const plan = (await PLAN[kind](db, actor, i)) as Awaited<ReturnType<(typeof PLAN)[K]>>;
  return { plan, result: await APPLY[kind](actor, i, plan.fingerprint) };
}
const HEAD = "Employee ID,Name,Email,Title,Department,Manager,Office\n";
const people = (rows: string, options = {}, actor = boss) => upload("people", HEAD + rows, options, actor);
const who = (name: string) => db.employee.findFirstOrThrow({ where: { email: at(name) }, include: { manager: true, grants: true } });
const count = (plan: { counts: { label: string; n: number }[] }) => Object.fromEntries(plan.counts.map((c) => [c.label, c.n]));

const THREE = `1,Asha Rao,${at("asha")},Head,Engineering,,Pune\n2,Dev Mehta,${at("dev")},Engineer,Engineering,${at("asha")},Pune\n3,Ira Sen,${at("ira")},Engineer,Engineering,1,Pune\n`;

describe("uploading employees", () => {
  it("brings people in with their managers, and nobody gets tickets, apps or messages", async () => {
    const { plan, result } = await people(THREE);
    expect(result).toEqual({ ok: true, message: "Brought in 3 new people and updated 0." });
    expect(count(plan)).toMatchObject({ new: 3, "to fix": 0 });
    expect((await who("dev")).manager?.email).toBe(at("asha"));
    expect((await who("ira")).manager?.email).toBe(at("asha"));
    expect(await who("asha")).toMatchObject({ role: "MANAGER", orgAdmin: false, employeeNumber: "1", grants: [] });
    expect([await db.ticket.count(), await db.notification.count(), await db.grant.count(), await db.account.count()]).toEqual([0, 0, 0, 1]);
    expect(await db.roleHistory.findMany({ where: { event: "ADDED", source: "UPLOAD" } })).toHaveLength(3);
    expect(await db.auditLog.findFirst({ where: { action: "upload_people" } })).toMatchObject({ outcome: "SUCCESS", actorId: boss.id });
  });

  it("the same file again changes nothing", async () => {
    await people(THREE);
    const { plan, result } = await people(THREE);
    expect(count(plan)).toMatchObject({ new: 0, changed: 0, "the same": 3, "to fix": 0 });
    expect(result.ok).toBe(true);
    expect(await db.employee.count()).toBe(4);
  });

  it("someone who married is the same person, found by employee number; their old sign-in ends", async () => {
    await people(THREE);
    const old = await who("dev");
    await db.account.create({ data: { employeeId: old.id, issuer: "email", subject: randomUUID(), email: old.email } });
    // The same number with both a new name and a new email could be anyone, so that waits for a person.
    const both = await people(`2,Dev Shah,${at("dev.shah")},Engineer,Engineering,,Pune`);
    expect(both.plan.fixes[0].problem).toMatch(/both different/);
    const { plan } = await people(`2,Dev Mehta,${at("dev.shah")},Engineer,Engineering,,Pune`);
    expect(plan.updates[0].said.join()).toContain("now signs in with this email");
    expect(await db.employee.findUnique({ where: { id: old.id }, include: { account: true } })).toMatchObject({ email: at("dev.shah"), account: null });
    expect(await db.employee.count()).toBe(4);
  });

  it("an old email given to someone new doesn't turn one person into the other", async () => {
    await people(THREE);
    const { plan } = await people(`77,Devika Nair,${at("dev")},Analyst,Engineering,,Pune`);
    expect(plan.fixes[0].problem).toMatch(/Dev Mehta has this email/);
    expect(await who("dev")).toMatchObject({ name: "Dev Mehta", employeeNumber: "2" });
  });

  it("bad rows wait in the list, good rows still go in", async () => {
    const { plan, result } = await people(
      `${THREE}4,No Email,,X,Engineering,,Pune\n5,Bad Email,not-an-email,X,Engineering,,Pune\n6,Copy One,${at("asha")},X,Engineering,,Pune\n3,Ira Sen,${at("ira")},Engineer,Engineering,1,Pune\n7,Lost Boss,${at("lost")},X,Engineering,${at("nobody")},Pune\n8,Named Boss,${at("named")},X,Engineering,Asha Rao,Pune\n`);
    expect(result.message).toBe("Brought in 5 new people and updated 0. 5 thing(s) to fix.");
    expect(plan.fixes.map((f) => [f.kind, f.line])).toEqual([["ROW", 5], ["ROW", 6], ["ROW", 7], ["MANAGER", 9], ["MANAGER", 10]]);
    expect(plan.names).toBe(1);
    expect(plan.lists.some((l) => l.title.startsWith("Exact copies"))).toBe(true);
    expect(await db.fixItem.count()).toBe(5);
    // The corrected file replaces the old problems.
    await people(`${THREE}7,Lost Boss,${at("lost")},X,Engineering,${at("asha")},Pune\n8,Named Boss,${at("named")},X,Engineering,${at("asha")},Pune\n`);
    expect(await db.fixItem.count()).toBe(0);
    expect((await who("lost")).manager?.email).toBe(at("asha"));
  });

  it("manager names work only when asked, and only when one person has that name", async () => {
    const rows = `${THREE}4,Asha Two,${at("asha2")},X,Engineering,,Pune\n5,Sam Roy,${at("sam1")},X,Engineering,Asha Rao,Pune\n6,Sam Roy,${at("sam2")},X,Engineering,,Pune\n7,Kay,${at("kay")},X,Engineering,Sam Roy,Pune\n`;
    const { plan } = await people(rows, { byName: true });
    expect(plan.fixes.map((f) => f.problem)).toEqual([expect.stringContaining('2 people are called "Sam Roy"')]);
    expect((await who("sam1")).manager?.email).toBe(at("asha"));
  });

  it("reporting in a circle is cut, not saved", async () => {
    const { plan } = await people(`1,Aa Aa,${at("a")},X,Engineering,${at("b")},Pune\n2,Bb Bb,${at("b")},X,Engineering,${at("c")},Pune\n3,Cc Cc,${at("c")},X,Engineering,${at("a")},Pune\n4,Dd Dd,${at("d")},X,Engineering,${at("d")},Pune\n5,Ee Ee,${at("e")},X,Engineering,${at("a")},Pune\n`);
    expect(plan.fixes.filter((f) => /circle/.test(f.problem))).toHaveLength(3);
    expect([(await who("a")).managerId, (await who("d")).managerId]).toEqual([null, null]);
    expect((await who("e")).manager?.email).toBe(at("a"));
  });

  it("asks once what an unknown department means, and remembers it", async () => {
    const rows = `1,Asha Rao,${at("asha")},Head,Engg,,Pune\n2,Dev Mehta,${at("dev")},Engineer,Engg,,Pune HQ\n`;
    const first = await people(rows);
    expect(first.result).toMatchObject({ ok: false, message: expect.stringMatching(/Say what the unknown names/) });
    expect(first.plan.questions.map((q) => [q.written, q.rows, q.answer])).toEqual([["Engg", 2, "ENG"], ["Pune HQ", 1, "PUNE"]].map((q) => [q[0], q[1], expect.any(String)]));
    const office = (await db.office.findFirstOrThrow()).id;
    const answers = { "DEPARTMENT:engg": "ENG", "OFFICE:pune hq": office };
    expect((await people(rows, { answers })).result.ok).toBe(true);
    expect((await people(rows.replaceAll("Head", "Chief"))).result.ok).toBe(true); // no question this time
    expect(await who("dev")).toMatchObject({ departmentId: "ENG", location: office });
  });

  it("a new department from the file: company admins only", async () => {
    await people(THREE);
    await db.employee.update({ where: { id: (await who("ira")).id }, data: { role: "IT_ADMIN", departmentId: "IT" } });
    const it = await load((await who("ira")).id);
    const row = `9,New One,${at("n1")},X,Legal,,Pune\n`, answers = { "DEPARTMENT:legal": "new" };
    expect((await people(row, { answers }, it)).result.ok).toBe(false);
    expect((await people(row, { answers })).result.ok).toBe(true);
    expect((await db.department.findFirst({ where: { id: (await who("n1")).departmentId } }))?.name).toBe("Legal");
  });

  it("another department shows which apps go, and moves waiting requests to the new manager", async () => {
    await people(THREE);
    const dev = await who("dev");
    await db.app.create({ data: { id: "git", name: "Git", description: "x", risk: "MEDIUM", allStaff: false } });
    await db.appDepartment.create({ data: { appId: "git", departmentId: "ENG" } });
    await db.app.create({ data: { id: "crm", name: "CRM", description: "x", risk: "MEDIUM", allStaff: true } });
    await db.grant.create({ data: { employeeId: dev.id, appId: "git", source: "RECORDED" } });
    const asked = await runTool("request_access", { app: "CRM", reason: "Customer calls" }, { user: await load(dev.id) });
    expect(asked.outcome).toBe("PENDING_APPROVAL");
    const { plan, result } = await people(`2,Dev Mehta,${at("dev")},Seller,IT,${at("ira")},Pune`);
    expect(result.ok).toBe(true);
    expect(plan.updates[0].said.join()).toMatch(/Remove Git/);
    expect(await who("dev")).toMatchObject({ grants: [], departmentId: "IT" });
    expect((await db.approval.findFirstOrThrow()).approverId).toBe((await who("ira")).id);
  });

  it("never brings back someone who left, never removes someone missing, never empties a value", async () => {
    await people(THREE);
    await applyLeave(boss, { employeeId: (await who("ira")).id });
    const { plan } = await people(`3,Ira Sen,${at("ira")},Engineer,Engineering,,Pune\n2,,${at("dev")},,,,\n`);
    expect(plan.fixes[0].problem).toMatch(/choose Rejoin/);
    expect((await who("ira")).active).toBe(false);
    expect(plan.updates).toEqual([]);
    expect(await who("dev")).toMatchObject({ name: "Dev Mehta", title: "Engineer", active: true, managerId: (await who("asha")).id });
    expect(plan.missing).toBe(1);
    expect((await who("asha")).active).toBe(true);
  });

  it("can't be used to gain power: no admins, not your own row, not a company admin by an IT admin", async () => {
    await people(THREE);
    const id = (await who("ira")).id;
    await db.employee.update({ where: { id }, data: { role: "IT_ADMIN", departmentId: "IT" } });
    const it = await load(id);
    const { plan } = await people(`3,Ira Sen,${at("ira")},CEO,IT,,Pune\n,Boss Two,${boss.email},Nobody,Engineering,${at("ira")},Pune\n8,Admin,${at("adm")},Company admin IT_ADMIN,IT,,Pune\n`, {}, it);
    expect(plan.lists.some((l) => l.title.startsWith("Your own row"))).toBe(true);
    expect(await load(id)).toMatchObject({ role: "IT_ADMIN", orgAdmin: false, title: "Engineer" });
    expect(await db.employee.findUnique({ where: { id: boss.id } })).toMatchObject({ name: "Boss One", managerId: null });
    expect(await who("adm")).toMatchObject({ role: "EMPLOYEE", orgAdmin: false });
    // Taking over a connected account by changing its email.
    await db.account.create({ data: { employeeId: (await who("dev")).id, issuer: "email", subject: randomUUID(), email: at("dev") } });
    const steal = await people(`2,Dev Mehta,${at("mine")},Engineer,Engineering,,Pune`, {}, it);
    expect(steal.plan.fixes[0].problem).toMatch(/Only a company admin/);
    expect((await who("dev")).email).toBe(at("dev"));
    expect((await people(THREE, {}, await load((await who("dev")).id))).result.message).toMatch(/Only IT admins/);
  });

  it("finds the person uploading as a manager by their number in the file, without changing their record", async () => {
    const { plan } = await people(`BK-1,Boss One,${boss.email},Big Chief,IT,,Pune\nBK-2,Divya Menon,${at("divya")},Lead,Engineering,BK-1,Pune\nBK-3,Rohan Das,${at("rohan")},Engineer,Engineering,BK-2,Pune\n`);
    expect(plan.fixes).toEqual([]);
    expect((await who("divya")).managerId).toBe(boss.id);
    expect((await who("rohan")).managerId).toBe((await who("divya")).id);
    expect(await db.employee.findUnique({ where: { id: boss.id } })).toMatchObject({ title: "IT Head", employeeNumber: null, managerId: null, orgAdmin: true });
  });

  it("is refused when something changed since the preview, and nothing is half done", async () => {
    const i = input("people", HEAD + THREE);
    const plan = await planPeople(db, boss, i);
    await db.employee.create({ data: { email: at("dev"), name: "Dev M", title: "X", role: "EMPLOYEE", departmentId: "ENG", location: "PUNE" } });
    expect((await applyPeople(boss, i, plan.fingerprint)).message).toMatch(/Something changed/);
    expect(await db.employee.count()).toBe(2);
  });
});

describe("the messy file: 1,000 made-up people, twice", () => {
  it("no duplicates, no tickets, the same result the second time", { timeout: 60_000 }, async () => {
    const depts = ["Engineering", "Engg", "IT", "Finanace"];
    const rows: string[] = [];
    for (let i = 1; i <= 1000; i++) {
      const manager = i <= 10 ? "" : i % 97 === 0 ? "gone@new.test" : i % 2 ? at(`p${(i % 10) + 1}`) : String((i % 10) + 1);
      const email = i % 250 === 0 ? "" : i % 3 ? at(`p${i}`) : ` ${at(`P${i}`).toUpperCase()} `;
      rows.push(`${i},"${i % 5 ? `Person  ${i}` : `Person, ${i}`}",${email},${i % 7 ? "Engineer" : ""},${depts[i % 4]},${manager},${i % 2 ? "Pune" : "PUNE "}`);
    }
    rows.push(rows[20], rows[21], "", `21,Someone Else,${at("p21")},X,IT,,Pune`);
    const csv = HEAD + rows.join("\r\n");
    const answers = { "DEPARTMENT:engg": "ENG", "DEPARTMENT:finanace": "new" };
    const start = performance.now();
    const first = await upload("people", csv, { answers });
    expect(performance.now() - start).toBeLessThan(20_000);
    expect(first.result.ok).toBe(true);
    expect(count(first.plan)).toMatchObject({ new: 996, changed: 0 });
    const emails = (await db.employee.findMany()).map((e) => e.email);
    expect(emails).toHaveLength(997);
    expect(new Set(emails.map((e) => e.trim().toLowerCase())).size).toBe(997);
    const fixes = await db.fixItem.count();
    const second = await upload("people", csv, { answers: {} });
    expect(second.result.ok).toBe(true);
    expect(count(second.plan)).toMatchObject({ new: 0, changed: 0 });
    expect([await db.employee.count(), await db.fixItem.count(), await db.ticket.count(), await db.notification.count()]).toEqual([997, fixes, 0, 0]);
  });
});

describe("fixing what's left", () => {
  it("one answer for everyone with the same missing manager; the problem goes away", async () => {
    const { plan } = await people(`${THREE}4,Dd Dd,${at("d")},X,Engineering,R. Kumar,Pune\n5,Ee Ee,${at("e")},X,Engineering,R. Kumar,Pune\n`);
    expect(plan.fixes).toHaveLength(2);
    const itemIds = (await db.fixItem.findMany()).map((f) => f.id);
    expect((await fixManagers(boss, { itemIds, managerId: (await who("dev")).id })).message).toMatch(/isn't a manager/);
    expect((await fixManagers(boss, { itemIds, managerId: (await who("asha")).id })).message).toMatch(/2 people/);
    expect((await who("d")).manager?.email).toBe(at("asha"));
    expect(await db.fixItem.count()).toBe(0);
    expect((await fixManagers(boss, { itemIds, managerId: (await who("asha")).id })).message).toMatch(/fixed already/);
  });
  it("never makes a circle, and only admins may fix or dismiss", async () => {
    await people(THREE);
    const [asha, dev] = [await who("asha"), await who("dev")];
    await db.employee.update({ where: { id: dev.id }, data: { role: "MANAGER" } });
    const item = await db.fixItem.create({ data: { upload: "PEOPLE", kind: "MANAGER", line: 2, about: "Asha", written: "Dev", problem: "x", employeeId: asha.id } });
    expect((await fixManagers(boss, { itemIds: [item.id], managerId: dev.id })).ok).toBe(false);
    const worker = await load((await who("ira")).id);
    expect((await dismissFixes(worker, [item.id])).ok).toBe(false);
    expect((await dismissFixes(boss, [item.id])).ok).toBe(true);
    expect((await who("asha")).managerId).toBeNull();
  });
});

const DEV = "Serial number,Model,Type,Owner,Purchase date,Warranty end date\n";
describe("uploading devices", () => {
  it("devices come in with owners and dates; the agent then answers the warranty question", async () => {
    await people(THREE);
    const asha = await load((await who("asha")).id);
    const ask = () => runTool("check_my_devices", {}, { user: asha });
    expect((await ask()).message).toMatch(/may be incomplete|no devices/i);
    const { plan, result } = await upload("devices", `${DEV}LT-1,Dell Latitude 7450,,${at("asha")},25/12/2025,24/12/2028\nLT-2,LG Monitor,,2,,\nLT-3,MacBook Pro,,,,\nLT-4,ThinkPad,Laptop,${at("nobody")},,31/02/2027\n`);
    expect(result.ok).toBe(true);
    expect(count(plan)).toMatchObject({ new: 4, "to fix": 2 });
    expect(await db.device.findMany({ orderBy: { serial: "asc" }, select: { serial: true, type: true, owner: { select: { name: true } } } })).toEqual([
      { serial: "LT-1", type: "LAPTOP", owner: { name: "Asha Rao" } }, { serial: "LT-2", type: "MONITOR", owner: { name: "Dev Mehta" } },
      { serial: "LT-3", type: "LAPTOP", owner: null }, { serial: "LT-4", type: "LAPTOP", owner: null },
    ]);
    expect(JSON.stringify(await ask())).toContain("2028");
    const [item] = await db.fixItem.findMany({ where: { kind: "OWNER" } });
    expect((await fixOwners(boss, { itemIds: [item.id], ownerId: asha.id })).ok).toBe(true);
    expect((await db.device.findFirstOrThrow({ where: { serial: "LT-4" } })).ownerId).toBe(asha.id);
  });
  it("the same file twice makes no copies, and a new owner is a change", async () => {
    await people(THREE);
    const row = (o: string) => `${DEV}LT-1,Dell,Laptop,${at(o)},2025-01-01,2028-01-01\n`;
    await upload("devices", row("asha"));
    expect(count((await upload("devices", row("asha").replace("LT-1", "lt-1"))).plan)).toMatchObject({ new: 0, changed: 0, "the same": 1 });
    expect((await upload("devices", row("dev"))).plan.updates[0].said).toEqual(["Who has it: Asha Rao → Dev Mehta"]);
    expect(await db.device.count()).toBe(1);
  });
  it("asks how dates are written when it can't tell", async () => {
    const csv = `${DEV}LT-1,Dell,Laptop,,03/04/2025,03/04/2028\n`;
    expect((await upload("devices", csv)).result.message).toMatch(/how the dates are written/);
    expect((await upload("devices", csv, { dates: "MDY" })).result.ok).toBe(true);
    expect((await db.device.findFirstOrThrow()).warrantyEndsAt).toEqual(new Date("2028-03-04T00:00:00Z"));
  });
  it("one by hand: add, correct, remove; employees can't; another company's can't be touched", async () => {
    await people(THREE);
    const base = { id: null, serial: "X-1", model: "Dell", type: "LAPTOP" as const, ownerId: (await who("dev")).id, purchased: null, warranty: "2028-01-01" };
    expect((await saveDevice(boss, base)).ok).toBe(true);
    expect((await saveDevice(boss, { ...base, serial: "x-1" })).message).toMatch(/already has that serial/);
    const d = await db.device.findFirstOrThrow();
    expect((await saveDevice(boss, { ...base, id: d.id, model: "Dell 2", ownerId: null })).ok).toBe(true);
    expect((await saveDevice(boss, { ...base, serial: "X-2", ownerId: "glx_007" })).message).toMatch(/works here/);
    expect((await saveDevice(await load((await who("dev")).id), { ...base, serial: "X-3" })).ok).toBe(false);
    const theirs = await dbFor("globex").device.findFirstOrThrow();
    expect((await removeDevice(boss, theirs.id)).ok).toBe(false);
    expect((await removeDevice(boss, d.id)).ok).toBe(true);
    expect(await dbFor("globex").device.count({ where: { id: theirs.id } })).toBe(1);
  });
});

describe("uploading who has which app", () => {
  beforeEach(async () => {
    await people(THREE);
    await db.app.createMany({ data: [{ id: "slack", name: "Slack", description: "x", risk: "LOW", allStaff: true }, { id: "git", name: "Git", description: "x", risk: "MEDIUM", allStaff: false }, { id: "aws", name: "AWS", description: "x", risk: "HIGH", allStaff: true }] });
  });
  const csv = (rows: string) => `Email,Apps\n${rows}`;
  it("records several apps per person, warns about odd ones, and sends nobody anything", async () => {
    const { plan, result } = await upload("access", csv(`${at("asha")},"Slack, Git"\n2,slack\n2,Slack\n${at("x")},Slack\n`));
    expect(result.message).toBe("Recorded 3 apps that people already have. 1 thing(s) to fix.");
    expect(plan.lists.find((l) => /isn't allowed/.test(l.title))?.lines).toEqual(["Asha Rao: Git"]);
    expect(await db.grant.findMany({ where: { source: "RECORDED" } })).toHaveLength(3);
    expect([await db.ticket.count(), await db.notification.count()]).toEqual([0, 0]);
    expect((await upload("access", csv(`2,Slack\n`))).plan.ready).toBe(0);
  });
  it("asks about unknown app names once, and can leave one out", async () => {
    const rows = csv(`${at("asha")},"Slack Enterprise; Minesweeper"\n`);
    expect((await upload("access", rows)).result.ok).toBe(false);
    expect((await upload("access", rows, { answers: { "APP:slack enterprise": "slack", "APP:minesweeper": "skip" } })).result.ok).toBe(true);
    expect((await upload("access", rows)).plan.questions).toEqual([]);
    expect(await db.grant.count()).toBe(1);
  });
  it("isn't a way around approvals", async () => {
    const id = (await who("ira")).id;
    await db.employee.update({ where: { id }, data: { role: "IT_ADMIN", departmentId: "IT" } });
    const { plan } = await upload("access", csv(`${at("ira")},Git\n${at("dev")},AWS\n${at("dev")},Git\n`), {}, await load(id));
    expect(plan.said).toEqual(["Dev Mehta: Git"]);
    expect(plan.fixes.map((f) => f.problem)).toEqual([expect.stringMatching(/Another admin/), expect.stringMatching(/only a company admin/)]);
  });
});

describe("a company with more work than the database gives at once", () => {
  it("1,100 open tickets and 600 waiting requests are all listed", { timeout: 60_000 }, async () => {
    await people(THREE);
    const asha = await who("asha");
    await db.app.create({ data: { id: "crm", name: "CRM", description: "x", risk: "MEDIUM", allStaff: true } });
    // Each from a different person: the database counts linked rows, not tickets.
    for (let from = 1; from <= 1100; from += 100) {
      const some = Array.from({ length: 100 }, (_, i) => from + i);
      const id = (i: number) => `${boss.org.id}-${i}`;
      await db.employee.createMany({ data: some.map((i) => ({ id: id(i), email: at(`t${i}`), name: `T ${i}`, title: "X", role: "EMPLOYEE", departmentId: "ENG", location: "MAIN", managerId: asha.id })) });
      await db.ticket.createMany({ data: some.map((i) => ({ number: i, title: `T${i}`, description: "x", category: "OTHER", priority: i === 1100 ? "URGENT" : "LOW", status: "OPEN", requesterId: id(i) })) });
      await db.approval.createMany({ data: some.filter((i) => i <= 600).map((i) => ({ requesterId: id(i), approverId: asha.id, appId: "crm", reason: "x", status: "PENDING" })) });
    }
    const { ticketsToDo } = await import("@/lib/tickets");
    const { pendingFor } = await import("@/lib/approvals");
    const todo = await ticketsToDo(boss);
    expect([todo.length, todo[0].number, new Set(todo.map((t) => t.id)).size]).toEqual([1100, 1100, 1100]);
    expect(await pendingFor(await load(asha.id))).toHaveLength(600);
    expect((await applyLeave(boss, { employeeId: asha.id })).ok).toBe(true);
  });
});
