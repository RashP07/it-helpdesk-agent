// My profile: what someone sees about themselves, and telling IT that something is wrong.

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CurrentUser } from "@/lib/auth/load-user";
import { loadUser } from "@/lib/auth/load-user";
import { allCompaniesDb, dbFor } from "@/lib/db";
import { myProfile, reportWrong, warrantyOf } from "@/lib/my-profile";
import { canOpenPage } from "@/lib/permissions";
import { sendReport } from "@/app/(app)/profile/actions";
import { wipe } from "../prisma/seed-globex";

let current: CurrentUser;
vi.mock("@/lib/auth/current-user", () => ({ requireUser: async () => current }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const made: string[] = [];
afterAll(async () => {
  for (const id of made) { await wipe(id); await allCompaniesDb.organization.delete({ where: { id } }); }
}, 60_000);

async function company() {
  const id = `me-${randomUUID().slice(0, 8)}`;
  await allCompaniesDb.organization.create({ data: { id, name: id } });
  made.push(id);
  const db = dbFor(id);
  await db.department.create({ data: { id: "ENG", name: "Engineering" } });
  await db.office.create({ data: { id: "MAIN", name: "Main office" } });
  const add = (key: string, name: string, role: string, managerId: string | null, more: object = {}) =>
    db.employee.create({ data: { id: `${id}-${key}`, email: `${key}@${id}.test`, name, title: "Tester", role, managerId, location: "MAIN", departmentId: "ENG", ...more } });
  await add("lead", "Lou Lead", "MANAGER", null);
  await add("ann", "Ann Able", "EMPLOYEE", `${id}-lead`, { employeeNumber: "E7" });
  await add("bob", "Bob Best", "EMPLOYEE", `${id}-lead`);
  await add("old", "Olga Old", "EMPLOYEE", `${id}-lead`, { active: false });
  for (const [key, name] of [["fig", "Drawly"], ["mail", "Maily"], ["pay", "Payly"]]) await db.app.create({ data: { id: key, name, description: `${name} app`, risk: "LOW", allStaff: true, needsInstall: key === "fig" } });
  const user = async (key: string) => (await loadUser({ id: `${id}-${key}` }))!;
  return { id, db, lead: await user("lead"), ann: await user("ann"), bob: await user("bob") };
}
let c: Awaited<ReturnType<typeof company>>, other: Awaited<ReturnType<typeof company>>;
beforeAll(async () => {
  c = await company(); other = await company();
  await c.db.device.createMany({ data: [
    { serial: "S-ANN", model: "Book 14", type: "LAPTOP", ownerId: c.ann.id, warrantyEndsAt: day("2020-01-01") },
    { serial: "S-BOB", model: "Book 16", type: "LAPTOP", ownerId: c.bob.id },
  ] });
  await other.db.device.create({ data: { serial: "S-OTHER", model: "Book X", type: "LAPTOP", ownerId: other.ann.id } });
  await c.db.grant.createMany({ data: [
    { employeeId: c.ann.id, appId: "mail", source: "BIRTHRIGHT" },
    { employeeId: c.ann.id, appId: "fig", source: "APPROVAL:secret-id" },
    { employeeId: c.bob.id, appId: "pay", source: "RECORDED" },
  ] });
  await c.db.ticket.create({ data: { number: 1001, title: "Install", description: "x", category: "SOFTWARE", priority: "MEDIUM", requesterId: c.ann.id, installAppId: "fig" } });
}, 60_000);

describe("what someone sees", () => {
  it("is their own details, devices and apps, and nobody else's", async () => {
    const p = await myProfile(c.ann);
    expect(p).toMatchObject({ employeeNumber: "E7", office: "Main office", manager: { name: "Lou Lead" }, team: [] });
    expect(p.devices.map((d) => [d.serial, d.warranty.text])).toEqual([["S-ANN", "Warranty ended 1 Jan 2020"]]);
    expect(p.apps.map((a) => [a.name, a.how, a.install])).toEqual([
      ["Drawly", "Your request was approved", { text: "Waiting for IT to install", number: 1001 }],
      ["Maily", "Comes with your department", null],
    ]);
    expect(JSON.stringify(p)).not.toMatch(/S-BOB|S-OTHER|Payly|secret-id/);
  });
  it("shows a manager their team, without people who left", async () => {
    expect((await myProfile(c.lead)).team).toEqual(["Ann Able", "Bob Best"]);
  });
  it("works for someone with nothing recorded", async () => {
    expect(await myProfile(other.bob)).toMatchObject({ employeeNumber: null, devices: [], apps: [] });
    expect((await myProfile(other.lead)).manager).toBeNull();
  });
  it("never gives away a planned last day", async () => {
    await c.db.employee.update({ where: { id: c.bob.id }, data: { endsOn: day("2031-05-06") } });
    expect(JSON.stringify(await myProfile(c.bob))).not.toMatch(/2031|endsOn/);
  });
  it("is open to every role, but doesn't open the People page", () => {
    for (const role of ["EMPLOYEE", "MANAGER", "IT_ADMIN"] as const) expect(canOpenPage({ role, orgAdmin: false }, "profile")).toBe(true);
    expect(canOpenPage({ role: "EMPLOYEE", orgAdmin: false }, "people")).toBe(false);
  });
});

describe("the warranty", () => {
  const today = day("2027-01-10");
  it.each([
    [null, "Warranty not known", "neutral"],
    ["2027-01-09", "Warranty ended 9 Jan 2027", "neutral"],
    ["2027-01-10", "Warranty ends 10 Jan 2027", "warning"], // the last day still counts
    ["2027-04-10", "Warranty ends 10 Apr 2027", "warning"],
    ["2027-04-11", "Under warranty until 11 Apr 2027", "ok"],
  ])("%s", (ends, text, tone) => expect(warrantyOf(ends ? day(ends) : null, today)).toEqual({ text, tone }));
});

describe("something is wrong", () => {
  it("opens a ticket for IT with what's recorded now, and changes nothing else", async () => {
    const before = await c.db.employee.findUniqueOrThrow({ where: { id: c.ann.id } });
    const r = await reportWrong(c.ann, { about: "DEVICE", text: "I have a \u202eBook 15 private-words" });
    expect(r.ok).toBe(true);
    const t = await c.db.ticket.findFirstOrThrow({ where: { requesterId: c.ann.id, title: "My device list is wrong" } });
    expect(t).toMatchObject({ status: "OPEN", category: "HARDWARE", priority: "LOW" });
    expect(t.description).toContain("I have a Book 15"); // without the hidden character
    expect(t.description).toContain("Recorded now: Book 14 (S-ANN).");
    expect(r.message).toContain(`#${t.number}`);
    expect(await c.db.employee.findUniqueOrThrow({ where: { id: c.ann.id } })).toEqual(before);
    const log = await c.db.auditLog.findFirstOrThrow({ where: { ticketId: t.id } });
    expect(log).toMatchObject({ actorId: c.ann.id, action: "create_ticket", outcome: "SUCCESS" });
    expect(`${log.input}${log.detail}`).not.toContain("private-words");
  });
  it("doesn't open a second one while IT has the first, also with two clicks at once", async () => {
    const send = () => reportWrong(c.bob, { about: "DETAILS", text: "My title is Senior Tester" });
    const both = await Promise.all([send(), send()]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    const again = await send();
    expect(again.ok).toBe(false);
    expect(again.message).toMatch(/already looking at this: ticket #\d+/);
    expect((await reportWrong(c.bob, { about: "APPS", text: "I don't use Payly" })).ok).toBe(true); // another kind is fine
    await c.db.ticket.updateMany({ where: { requesterId: c.bob.id, title: "My details are wrong" }, data: { status: "RESOLVED", resolvedAt: new Date() } });
    expect((await send()).ok).toBe(true); // and once it's closed
  });
  it("warns IT to check who it is before changing an email", async () => {
    const t = await c.db.ticket.findFirstOrThrow({ where: { requesterId: c.bob.id, title: "My details are wrong" } });
    expect(t.description).toContain("Before changing an email, check with them");
  });
  it("refuses empty, invisible or too long text and an unknown kind", async () => {
    current = other.ann;
    for (const input of [{ about: "DETAILS", text: "    " }, { about: "DETAILS", text: "\u200b".repeat(9) }, { about: "DETAILS", text: "x".repeat(501) }, { about: "constructor", text: "long enough" }]) {
      expect((await sendReport(input as never)).ok).toBe(false);
    }
    expect(await other.db.ticket.count()).toBe(0);
  });
  it("is always for the signed-in person, whatever the browser sends", async () => {
    current = other.ann;
    expect((await sendReport({ about: "APPS", text: "Maily is missing", userId: other.bob.id, requesterId: other.bob.id } as never)).ok).toBe(true);
    expect((await other.db.ticket.findMany()).map((t) => t.requesterId)).toEqual([other.ann.id]);
  });
});
