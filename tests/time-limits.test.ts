import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { decidesFor, setStandIn, standInOf, withStandIn } from "@/lib/cover";
import { isoDay, readDay, todayAt } from "@/lib/days";
import { allCompaniesDb, dbFor } from "@/lib/db";
import { runDates } from "@/lib/jobs/dates";
import { remindWaiting } from "@/lib/jobs/reminders";
import { warnTickets } from "@/lib/jobs/ticket-times";
import { applyJoin, applyLeave } from "@/lib/jml";
import { addHoliday, removeHoliday, setLimits, setOfficeTimeZone, setTimeZone, setWorkHours } from "@/lib/settings";
import { DEFAULT_LIMITS, progress, loadRules, timesFor, wasLate } from "@/lib/ticket-clock";
import { decideTicket, openTicket, setPriority, ticketsToDo, ticketStatus, timeReport, workTicket } from "@/lib/tickets";
import { addWorking, DEFAULT_HOURS, isOpen, makeHours, opensBefore, opensOn, readTime, sayMins, sayMoment, workingMins } from "@/lib/work-time";

// Stage 7. 4 January 2027 is a Monday. Each test has a company of its own.

type Org = { id: string; name: string };
let org: Org, db: ReturnType<typeof dbFor>, meera: CurrentUser, sam: CurrentUser, boss: CurrentUser, priya: CurrentUser;
const mine: string[] = [];
const at = (iso: string) => new Date(iso);
const goTo = (iso: string) => vi.setSystemTime(at(iso));
const iso = (d: Date | null) => d && d.toISOString().slice(0, 16);

async function person(name: string, over: Record<string, unknown> = {}) {
  const id = randomUUID();
  await db.employee.create({ data: { id, email: `${id}@seven.test`, name, title: "Tester", location: "MAIN", role: "EMPLOYEE", departmentId: "MKT", ...over } });
  return (await loadUser({ id }))!;
}
beforeEach(async () => {
  vi.stubEnv("NODE_ENV", "development"); // emails are on, and kept here
  vi.useFakeTimers({ now: at("2027-01-04T09:00:00Z"), toFake: ["Date"] });
  org = { id: randomUUID(), name: "Seven Ltd" };
  mine.push(org.id);
  await allCompaniesDb.organization.create({ data: org });
  db = dbFor(org.id);
  await db.office.createMany({ data: [{ id: "MAIN", name: "Main" }, { id: "TOKYO", name: "Tokyo" }] });
  await db.department.createMany({ data: [{ id: "IT", name: "IT" }, { id: "MKT", name: "Marketing" }] });
  meera = await person("Meera Iyer", { role: "IT_ADMIN", departmentId: "IT", orgAdmin: true });
  sam = await person("Sam Lee", { role: "IT_ADMIN", departmentId: "IT" });
  boss = await person("Rahul Verma", { role: "MANAGER" });
  priya = await person("Priya Shah", { managerId: boss.id });
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
afterAll(async () => {
  const { wipe } = await import("../prisma/seed-globex");
  for (const id of mine) { await wipe(id); await allCompaniesDb.organization.delete({ where: { id } }); }
});

const open = (over: Partial<Parameters<typeof openTicket>[1]> = {}) => openTicket(db, { title: "VPN drops", description: "x", category: "NETWORK", priority: "URGENT", requesterId: priya.id, ...over });
const get = (id: string) => db.ticket.findUniqueOrThrow({ where: { id } });
const notes = async (who: CurrentUser) => (await db.notification.findMany({ where: { employeeId: who.id }, orderBy: { createdAt: "asc" } })).map((n) => n.text);
const clearNotes = () => db.notification.deleteMany();
const warnAt = (when: string) => { goTo(when); return warnTickets(org, at(when)); };

describe("working time", () => {
  const h = makeHours(DEFAULT_HOURS);
  const plus = (from: string, hours: number, hrs = h) => iso(addWorking(hrs, at(from), hours * 60));

  it("skips nights and weekends", () => {
    expect(plus("2027-01-04T09:00:00Z", 4)).toBe("2027-01-04T13:00");
    expect(plus("2027-01-04T15:00:00Z", 4)).toBe("2027-01-05T11:00"); // over a night
    expect(plus("2027-01-08T15:00:00Z", 4)).toBe("2027-01-11T11:00"); // Friday to Monday
    expect(plus("2027-01-09T12:00:00Z", 4)).toBe("2027-01-11T13:00"); // asked on Saturday
    expect(plus("2027-01-04T22:00:00Z", 4)).toBe("2027-01-05T13:00"); // asked at night
    expect(plus("2027-01-04T06:00:00Z", 4)).toBe("2027-01-04T13:00"); // asked early
    expect(plus("2027-01-04T09:00:00Z", 8)).toBe("2027-01-04T17:00"); // exactly at closing time
    expect(plus("2027-01-04T09:00:00Z", 40)).toBe("2027-01-08T17:00");
  });

  it("skips holidays, also next to a weekend", () => {
    const closed = makeHours(DEFAULT_HOURS, [readDay("2027-01-08")!, readDay("2027-01-11")!]);
    expect(plus("2027-01-07T15:00:00Z", 4, closed)).toBe("2027-01-12T11:00");
    expect(isOpen(closed, at("2027-01-08T10:00:00Z"))).toBe(false);
    expect(iso(opensOn(closed, readDay("2027-01-08")!))).toBe("2027-01-12T09:00");
    expect(iso(opensBefore(closed, readDay("2027-01-12")!, 1))).toBe("2027-01-07T09:00");
  });

  it("follows other weekends, hours and time zones", () => {
    const gulf = makeHours({ timeZone: "Asia/Dubai", workDays: "0,1,2,3,4", workFrom: 480, workUntil: 960 });
    expect(plus("2027-01-07T11:00:00Z", 2, gulf)).toBe("2027-01-10T05:00"); // Thursday 15:00 there to Sunday 09:00
    const india = makeHours({ ...DEFAULT_HOURS, timeZone: "Asia/Kolkata" });
    expect(plus("2027-01-04T10:30:00Z", 2, india)).toBe("2027-01-05T04:30"); // 16:00 there to 10:00 the next day
    const allDay = makeHours({ timeZone: "UTC", workDays: "0,1,2,3,4,5,6", workFrom: 0, workUntil: 1440 });
    expect(plus("2027-01-09T20:00:00Z", 10, allDay)).toBe("2027-01-10T06:00");
  });

  it("is right when the clocks change", () => {
    const berlin = makeHours({ ...DEFAULT_HOURS, timeZone: "Europe/Berlin" }); // summer time starts on Sunday 28 March 2027
    expect(plus("2027-03-26T15:00:00Z", 2, berlin)).toBe("2027-03-29T08:00"); // Friday 16:00 to Monday 10:00, now UTC+2
    const newYork = makeHours({ timeZone: "America/New_York", workDays: "0,1,2,3,4,5,6", workFrom: 240, workUntil: 600 }); // changes on 14 March at 02:00
    expect(plus("2027-03-14T00:00:00Z", 1, newYork)).toBe("2027-03-14T09:00"); // opens at 04:00 there, which is now 08:00 UTC
    const nights = makeHours({ timeZone: "Europe/Berlin", workDays: "0,1,2,3,4,5,6", workFrom: 0, workUntil: 1440 });
    expect(workingMins(nights, at("2027-03-27T23:00:00Z"), at("2027-03-28T22:00:00Z"))).toBe(23 * 60); // that day has 23 hours
    expect(workingMins(nights, at("2027-10-30T22:00:00Z"), at("2027-10-31T23:00:00Z"))).toBe(25 * 60);
  });

  it("measures the same time it adds, from any moment", () => {
    const hours = makeHours({ ...DEFAULT_HOURS, timeZone: "America/New_York" }, [readDay("2027-03-15")!]);
    for (let i = 0; i < 300; i++) {
      const from = new Date(+at("2027-03-01T00:00:00Z") + i * 97 * 60_000);
      const mins = 1 + ((i * 53) % 2400);
      const to = addWorking(hours, from, mins)!;
      expect(workingMins(hours, from, to)).toBe(mins);
    }
    expect(workingMins(hours, at("2027-03-05T00:00:00Z"), at("2027-03-01T00:00:00Z"))).toBe(0);
  });

  it("never runs forever when nobody ever works", () => {
    expect(addWorking(makeHours({ ...DEFAULT_HOURS, workDays: "9" }), at("2027-01-04T09:00:00Z"), 60)).toBeNull();
  });

  it("says it in plain words", () => {
    expect([sayMins(0), sayMins(45), sayMins(130), sayMins(480), sayMins(700), sayMins(1500, 1440)]).toEqual(["1 min", "45 min", "2 h", "1 day", "1 day 3 h", "1 day 1 h"]);
    expect(sayMoment("Asia/Kolkata", at("2027-01-04T09:30:00Z"))).toBe("Mon 4 Jan, 15:00");
    expect([readTime("09:30"), readTime("24:00"), readTime("25:00"), readTime("9:30"), readTime("09:61"), readTime("")]).toEqual([570, 1440, null, null, null, null]);
  });
});

describe("a ticket's clock", () => {
  it("starts at once for a problem, by its priority", async () => {
    for (const [priority, due] of [["URGENT", "2027-01-04T13:00"], ["HIGH", "2027-01-04T17:00"], ["MEDIUM", "2027-01-06T17:00"], ["LOW", "2027-01-08T17:00"]]) {
      expect(iso((await open({ priority })).dueAt)).toBe(due);
    }
    expect(iso((await open()).warnAt)).toBe("2027-01-04T12:00");
  });

  it("starts when the manager says yes, not before", async () => {
    const t = await open({ status: "AWAITING_APPROVAL", approverId: boss.id, priority: "HIGH" });
    expect(t).toMatchObject({ clockFrom: null, dueAt: null });
    goTo("2027-01-07T10:00:00Z");
    expect((await decideTicket(boss, t.id, "APPROVE")).ok).toBe(true);
    expect(iso((await get(t.id)).dueAt)).toBe("2027-01-08T10:00");
    const no = await open({ status: "AWAITING_APPROVAL", approverId: boss.id });
    await decideTicket(boss, no.id, "DENY", "Not now");
    expect((await get(no.id)).dueAt).toBeNull();
  });

  it("can count nights and weekends for urgent tickets only", async () => {
    goTo("2027-01-08T16:00:00Z"); // Friday
    expect((await setLimits(meera, { urgent: 4, high: 8, medium: null, low: null, allHours: true })).ok).toBe(true);
    expect(iso((await open()).dueAt)).toBe("2027-01-08T20:00");
    expect(iso((await open({ priority: "HIGH" })).dueAt)).toBe("2027-01-11T16:00");
    expect(await open({ priority: "LOW" })).toMatchObject({ dueAt: null, warnAt: null });
  });

  it("stops while on hold and goes on after", async () => {
    const t = await open({ priority: "HIGH" }); // due today at 17:00
    goTo("2027-01-04T11:00:00Z");
    expect((await workTicket(meera, t.id, "HOLD", "Waiting for the new screen")).message).toContain("on hold");
    expect(ticketStatus({ ...(await get(t.id)) }).text).toBe("On hold");
    expect((await notes(priya)).at(-1)).toContain("Waiting for the new screen");
    expect((await workTicket(meera, t.id, "HOLD", "Again")).ok).toBe(false);
    goTo("2027-01-06T10:00:00Z"); // held 6 + 8 + 1 hours
    expect((await workTicket(sam, t.id, "RESUME")).ok).toBe(true);
    const after = await get(t.id);
    expect(after).toMatchObject({ pausedAt: null, pauseNote: null, pausedMins: 15 * 60, assigneeId: sam.id });
    expect(iso(after.dueAt)).toBe("2027-01-06T16:00"); // 6 of the 8 hours were left
    expect((await workTicket(sam, t.id, "RESUME")).ok).toBe(false);
  });

  it("needs a reason to hold, and only IT can", async () => {
    const t = await open();
    expect((await workTicket(meera, t.id, "HOLD", " ")).ok).toBe(false);
    expect((await workTicket(priya, t.id, "HOLD", "Because")).ok).toBe(false);
    expect((await setPriority(priya, t.id, "URGENT")).message).toContain("Only IT admins");
    expect((await get(t.id)).pausedAt).toBeNull();
  });

  it("closing a ticket on hold doesn't make it late", async () => {
    const t = await open();
    goTo("2027-01-04T10:00:00Z");
    await workTicket(meera, t.id, "HOLD", "Waiting for a part");
    goTo("2027-01-12T10:00:00Z");
    expect((await workTicket(meera, t.id, "DONE")).ok).toBe(true);
    expect(wasLate(await get(t.id))).toBe(false);
  });

  it("a hold for an urgent ticket that counts all hours is measured in all hours", async () => {
    await setLimits(meera, { urgent: 4, high: 8, medium: 24, low: 40, allHours: true });
    const t = await open();
    goTo("2027-01-04T10:00:00Z");
    await workTicket(meera, t.id, "HOLD", "Waiting for a part");
    goTo("2027-01-05T10:00:00Z");
    await workTicket(meera, t.id, "RESUME");
    expect(iso((await get(t.id)).dueAt)).toBe("2027-01-05T13:00");
  });

  it("raising the priority starts the shorter limit now", async () => {
    const t = await open({ priority: "LOW" });
    goTo("2027-01-06T10:00:00Z");
    const r = await setPriority(meera, t.id, "URGENT");
    expect(r.message).toContain("due Wed 6 Jan, 14:00");
    expect(iso((await get(t.id)).dueAt)).toBe("2027-01-06T14:00");
    expect((await notes(priya)).at(-1)).toContain("from low to urgent");
    // Lowering it counts from where it was.
    await setPriority(meera, t.id, "LOW");
    expect(iso((await get(t.id)).dueAt)).toBe("2027-01-13T10:00");
    expect((await setPriority(meera, t.id, "LOW")).ok).toBe(false);
  });

  it("raising the priority doesn't hide that it's late", async () => {
    const t = await open({ priority: "HIGH" });
    goTo("2027-01-06T10:00:00Z");
    await setPriority(meera, t.id, "URGENT");
    expect(+(await get(t.id)).dueAt!).toBeLessThan(+at("2027-01-06T10:00:00Z"));
  });

  it("raising it during a hold only counts the hold from then", async () => {
    const t = await open({ priority: "LOW" });
    await workTicket(meera, t.id, "HOLD", "Waiting for a part");
    goTo("2027-01-05T10:00:00Z");
    await setPriority(meera, t.id, "URGENT");
    goTo("2027-01-05T12:00:00Z");
    await workTicket(meera, t.id, "RESUME");
    expect(iso((await get(t.id)).dueAt)).toBe("2027-01-05T16:00");
  });

  it("a finished ticket can't change priority", async () => {
    const t = await open();
    await workTicket(meera, t.id, "DONE");
    expect((await setPriority(meera, t.id, "LOW")).ok).toBe(false);
  });

  it("a new joiner's laptop is due on their first day, not in 8 hours", async () => {
    const input = { name: "Asha Rao", email: `a${randomUUID().slice(0, 8)}@seven.test`, title: "Designer", role: "EMPLOYEE" as const, departmentId: "MKT", managerId: boss.id, location: "MAIN" };
    const r = await applyJoin(meera, { ...input, startsOn: "2027-01-23" }); // a Saturday
    expect(r.ok).toBe(true);
    const laptop = () => db.ticket.findFirstOrThrow({ where: { category: "HARDWARE" } });
    expect(iso((await laptop()).dueAt)).toBe("2027-01-25T09:00");
    expect(iso((await laptop()).warnAt)).toBe("2027-01-21T09:00"); // two working days before
    // A hold doesn't move their first day.
    await workTicket(meera, (await laptop()).id, "HOLD", "Waiting for the shop");
    goTo("2027-01-05T09:00:00Z");
    await workTicket(meera, (await laptop()).id, "RESUME");
    expect(iso((await laptop()).dueAt)).toBe("2027-01-25T09:00");
    // Another start date moves it, and so does starting today.
    await applyJoin(meera, { ...input, rejoinId: r.employeeId, startsOn: "2027-02-01" });
    expect(iso((await laptop()).dueAt)).toBe("2027-02-01T09:00");
    await applyJoin(meera, { ...input, rejoinId: r.employeeId });
    expect(await db.ticket.count({ where: { category: "HARDWARE" } })).toBe(1);
    expect(iso((await laptop()).dueAt)).toBe("2027-01-05T09:00");
  });

  it("keeps running when whoever worked on it leaves", async () => {
    const t = await open({ priority: "HIGH" });
    await workTicket(sam, t.id, "START");
    await applyLeave(meera, { employeeId: sam.id });
    expect(await get(t.id)).toMatchObject({ status: "OPEN", assigneeId: null, dueAt: t.dueAt });
  });

  it("shows urgent first, then what's due first, and what's on hold last", async () => {
    const [low, held, urgent, high] = [await open({ priority: "LOW" }), await open(), await open(), await open({ priority: "HIGH" })];
    await workTicket(meera, held.id, "HOLD", "Waiting for a part");
    expect((await ticketsToDo(meera)).map((t) => t.id)).toEqual([urgent.id, high.id, low.id, held.id]);
  });
});

describe("changing the settings", () => {
  it("a new holiday moves open tickets, not finished ones", async () => {
    const [a, done] = [await open({ priority: "MEDIUM" }), await open({ priority: "MEDIUM" })];
    await workTicket(meera, done.id, "DONE");
    const r = await addHoliday(meera, { name: "Founders' Day", from: "2027-01-05" });
    expect(r.message).toContain("1 open ticket has a new due time");
    expect(iso((await get(a.id)).dueAt)).toBe("2027-01-07T17:00");
    expect(iso((await get(done.id)).dueAt)).toBe("2027-01-06T17:00");
    await removeHoliday(meera, (await db.holiday.findFirstOrThrow()).id);
    expect(iso((await get(a.id)).dueAt)).toBe("2027-01-06T17:00");
  });

  it("holidays: several days at once, no doubles, no nonsense", async () => {
    expect((await addHoliday(meera, { name: "Winter break", from: "2027-12-24", until: "2027-12-31" })).message).toContain("8 days");
    expect((await addHoliday(meera, { name: "Christmas", from: "2027-12-25" })).ok).toBe(false);
    expect((await addHoliday(meera, { name: "Longer", from: "2027-12-30", until: "2028-01-01" })).ok).toBe(true);
    expect(await db.holiday.count()).toBe(9);
    for (const bad of [{ from: "2027-05-02", until: "2027-05-01" }, { from: "2027-02-30" }, { from: "2027-03-01", until: "2027-04-30" }, { from: "2040-01-01" }]) {
      expect((await addHoliday(meera, { name: "Bad", ...bad })).ok).toBe(false);
    }
  });

  it("new hours, limits and time zones move open tickets", async () => {
    const t = await open({ priority: "HIGH" });
    await setWorkHours(meera, { days: [1, 2, 3, 4, 5], from: "09:00", until: "13:00" });
    expect(iso((await get(t.id)).dueAt)).toBe("2027-01-05T13:00");
    await setLimits(meera, { urgent: 1, high: 2, medium: 3, low: 4, allHours: false });
    expect(iso((await get(t.id)).dueAt)).toBe("2027-01-04T11:00");
    await setTimeZone(meera, "America/New_York");
    expect(iso((await get(t.id)).dueAt)).toBe("2027-01-04T16:00");
    await setLimits(meera, { urgent: 1, high: null, medium: 3, low: 4, allHours: false });
    expect((await get(t.id)).dueAt).toBeNull();
  });

  it("refuses hours and limits that make no sense, and anyone who isn't a company admin", async () => {
    const week = [1, 2, 3, 4, 5];
    for (const bad of [{ days: [], from: "09:00", until: "17:00" }, { days: [7], from: "09:00", until: "17:00" }, { days: week, from: "17:00", until: "09:00" }, { days: week, from: "09:00", until: "09:30" }, { days: week, from: "", until: "17:00" }]) {
      expect((await setWorkHours(meera, bad)).ok).toBe(false);
    }
    expect((await setWorkHours(meera, { days: week, from: "00:00", until: "00:00" })).ok).toBe(true); // all day
    expect(await db.companySetup.findFirst()).toMatchObject({ workFrom: 0, workUntil: 1440 });
    for (const urgent of [0, -1, 1.5, 1001]) expect((await setLimits(meera, { urgent, high: 1, medium: 1, low: 1, allHours: false })).ok).toBe(false);
    for (const r of [await setWorkHours(sam, { days: week, from: "09:00", until: "17:00" }), await setLimits(sam, { urgent: 1, high: 1, medium: 1, low: 1, allHours: false }), await addHoliday(sam, { name: "Mine", from: "2027-01-05" }), await setOfficeTimeZone(sam, { officeId: "MAIN", timeZone: "UTC" })]) {
      expect(r).toMatchObject({ ok: false, message: "Only company admins can change these settings." });
    }
  });

  it("without any settings, the usual ones count", async () => {
    expect((await loadRules(db)).limits).toEqual(DEFAULT_LIMITS);
    await setTimeZone(meera, "UTC");
    expect((await loadRules(db)).limits).toEqual(DEFAULT_LIMITS); // the same as the database's own defaults
  });
});

describe("warnings", () => {
  const about = async (who: CurrentUser, word: string) => (await notes(who)).filter((n) => n.includes(word)).length;

  it("warns once before the limit and once when it has passed", async () => {
    const t = await open();
    await warnAt("2027-01-04T11:55:00Z");
    expect(await about(meera, "due soon")).toBe(0);
    for (const when of ["2027-01-04T12:00:00Z", "2027-01-04T12:05:00Z", "2027-01-04T12:55:00Z"]) await warnAt(when);
    expect(await about(meera, `1 ticket is due soon: #${t.number} (urgent) for Priya Shah, due Mon 4 Jan, 13:00`)).toBe(1);
    expect(await about(sam, "due soon")).toBe(1); // nobody works on it, so all of IT
    for (const when of ["2027-01-04T13:00:00Z", "2027-01-04T13:05:00Z", "2027-01-05T10:00:00Z"]) await warnAt(when);
    expect(await about(meera, "1 ticket is late")).toBe(1);
    expect(await about(priya, "late")).toBe(0);
  });

  it("the warning goes to whoever works on it, the late one to all of IT", async () => {
    const t = await open();
    await workTicket(sam, t.id, "START");
    await warnAt("2027-01-04T12:10:00Z");
    expect([await about(sam, "due soon"), await about(meera, "due soon")]).toEqual([1, 0]);
    await warnAt("2027-01-04T13:10:00Z");
    expect([await about(sam, "late"), await about(meera, "late")]).toEqual([1, 1]);
  });

  it("nothing at night, on a weekend or on a holiday, unless urgent tickets count then", async () => {
    await addHoliday(meera, { name: "Holiday", from: "2027-01-11" });
    goTo("2027-01-08T14:00:00Z"); // Friday; due Tuesday at 10:00
    await open();
    for (const when of ["2027-01-08T20:00:00Z", "2027-01-09T12:00:00Z", "2027-01-11T12:00:00Z"]) await warnAt(when);
    expect(await notes(sam)).toEqual([]);
    await warnAt("2027-01-12T09:00:00Z");
    expect(await about(sam, "due soon")).toBe(1);
    await clearNotes();
    await setLimits(meera, { urgent: 4, high: 8, medium: 24, low: 40, allHours: true });
    goTo("2027-01-16T01:00:00Z"); // a Saturday night
    await open();
    await warnAt("2027-01-16T05:01:00Z");
    expect(await about(sam, "late")).toBe(1);
  });

  it("after the server was off, it says late and not also soon", async () => {
    await open();
    await warnAt("2027-01-06T10:00:00Z");
    expect(await notes(sam)).toHaveLength(1);
    expect(await about(sam, "late")).toBe(1);
  });

  it("not for finished tickets, ones on hold, or ones waiting for a manager", async () => {
    const [done, held] = [await open(), await open()];
    await open({ status: "AWAITING_APPROVAL", approverId: boss.id });
    await workTicket(meera, done.id, "DONE");
    await workTicket(meera, held.id, "HOLD", "Waiting for a part");
    await warnAt("2027-01-05T10:00:00Z");
    expect(await notes(sam)).toEqual([]);
    // Held for a week: it asks once whether it still has to wait.
    await warnAt("2027-01-11T10:00:00Z");
    await warnAt("2027-01-12T10:00:00Z");
    expect(await about(meera, "still on hold")).toBe(1);
  });

  it("warns again when the due time changed", async () => {
    const t = await open();
    await warnAt("2027-01-04T12:10:00Z");
    await setPriority(meera, t.id, "HIGH");
    await warnAt("2027-01-04T15:10:00Z");
    expect(await about(sam, "due soon")).toBe(2);
  });

  it("the email has no text an employee typed", async () => {
    await open({ title: "Click evil.example now" });
    await warnAt("2027-01-04T13:10:00Z");
    const mails = await db.email.findMany({ where: { kind: "TICKET_TIMES" } });
    expect(mails).toHaveLength(2);
    for (const m of mails) { expect(m.subject).toBe("1 ticket is late"); expect(m.body).toContain("Priya Shah"); expect(m.body + m.subject).not.toContain("evil"); }
  });

  it("tickets from before there were limits start counting now", async () => {
    const t = await db.ticket.create({ data: { number: 1, title: "Old", description: "x", category: "OTHER", priority: "HIGH", requesterId: priya.id, createdAt: at("2026-06-01T00:00:00Z") } });
    await warnAt("2027-01-04T10:00:00Z");
    expect(iso((await get(t.id)).dueAt)).toBe("2027-01-05T10:00");
    expect(await notes(sam)).toEqual([]);
  });

  it("handles more tickets than the database takes at once", async () => {
    await db.ticket.createMany({ data: Array.from({ length: 900 }, (_, i) => ({ number: 5000 + i, title: "T", description: "x", category: "OTHER", priority: "LOW", requesterId: priya.id, clockFrom: at("2027-01-01T09:00:00Z"), dueAt: at("2027-01-04T09:30:00Z"), warnAt: at("2027-01-04T09:00:00Z") })) });
    await warnAt("2027-01-04T10:00:00Z");
    await warnAt("2027-01-04T10:05:00Z");
    expect(await notes(sam)).toHaveLength(1);
    expect((await notes(sam))[0]).toContain("900 tickets are late");
  }, 60_000);
});

describe("the late report", () => {
  it("counts what IT finished, and leaves out what wasn't up to IT", async () => {
    const [fast, slow, cancelled, held, stillOpen] = [await open(), await open(), await open(), await open(), await open()];
    const denied = await open({ status: "AWAITING_APPROVAL", approverId: boss.id });
    await workTicket(meera, fast.id, "DONE");
    await workTicket(meera, held.id, "HOLD", "Waiting for a part");
    goTo("2027-01-05T10:00:00Z"); // five working hours late
    await decideTicket(boss, denied.id, "DENY", "Not now");
    await workTicket(meera, slow.id, "NO", "Can't be repaired");
    await db.ticket.update({ where: { id: cancelled.id }, data: { status: "CLOSED", closedAs: "NOT_NEEDED", resolvedAt: new Date() } });
    const r = await timeReport(meera, at("2027-01-01T00:00:00Z"));
    expect(r.finished.map((t) => [t.id, t.late?.mins ?? null]).sort()).toEqual([[fast.id, null], [slow.id, 300]].sort());
    expect(r.lateNow.map((t) => t.id)).toEqual([stillOpen.id]);
    expect((await timeReport(meera, at("2027-01-05T00:00:00Z"))).finished.map((t) => t.id)).toEqual([slow.id]);
  });

  it("the time left is working time", async () => {
    const rules = await loadRules(db);
    const t = await open({ priority: "HIGH" });
    const at5 = progress(rules, t, at("2027-01-04T12:00:00Z"));
    expect(at5).toEqual({ state: "ok", mins: 300, day: 480 });
    expect(progress(rules, t, at("2027-01-04T15:00:00Z"))?.state).toBe("soon");
    expect(progress(rules, t, at("2027-01-04T17:00:00Z"))).toMatchObject({ state: "late", mins: 0 });
    expect(progress(rules, t, at("2027-01-05T10:00:00Z"))).toMatchObject({ state: "late", mins: 60 });
    expect(timesFor(rules, { priority: "LOW", clockFrom: at("2027-01-04T09:00:00Z"), pausedMins: 60 }).dueAt?.toISOString()).toBe("2027-01-11T10:00:00.000Z");
  });
});

describe("other companies", () => {
  it("can't touch or count these tickets", async () => {
    const t = await open();
    const nora = (await loadUser({ id: "glx_001" }))!;
    for (const r of [await setPriority(nora, t.id, "LOW"), await workTicket(nora, t.id, "HOLD", "Not yours")]) expect(r).toEqual({ ok: false, message: "That ticket doesn't exist." });
    goTo("2027-01-06T10:00:00Z");
    expect((await timeReport(nora, at("2026-01-01T00:00:00Z"))).lateNow.map((x) => x.id)).not.toContain(t.id);
    await addHoliday(nora, { name: "Theirs", from: "2027-01-07" });
    expect((await get(t.id)).dueAt).toEqual(t.dueAt);
    await dbFor("globex").holiday.deleteMany({ where: { name: "Theirs" } });
  });
});

describe("offices in other time zones", () => {
  it("a last day ends when it ends at that office", async () => {
    await setOfficeTimeZone(meera, { officeId: "TOKYO", timeZone: "Asia/Tokyo" });
    const [there, here] = [await person("Ken Ito", { location: "TOKYO", endsOn: readDay("2027-01-04") }), await person("Ann Low", { endsOn: readDay("2027-01-04") })];
    goTo("2027-01-04T14:00:00Z"); // 23:00 in Tokyo
    await runDates(org, new Date());
    expect((await db.employee.findUniqueOrThrow({ where: { id: there.id } })).active).toBe(true);
    expect((await notes(meera)).join()).not.toContain("couldn't be done"); // not even tried yet
    goTo("2027-01-04T16:00:00Z"); // already the 5th in Tokyo
    expect(isoDay(await todayAt(db, "TOKYO"))).toBe("2027-01-05");
    await runDates(org, new Date());
    expect((await db.employee.findUniqueOrThrow({ where: { id: there.id } })).active).toBe(false);
    expect((await db.employee.findUniqueOrThrow({ where: { id: here.id } })).active).toBe(true);
  });

  it("and west of the company, it ends later", async () => {
    await setOfficeTimeZone(meera, { officeId: "TOKYO", timeZone: "America/Los_Angeles" });
    const p = await person("Kim Bay", { location: "TOKYO", endsOn: readDay("2027-01-04") });
    goTo("2027-01-05T03:00:00Z");
    await runDates(org, new Date());
    expect((await db.employee.findUniqueOrThrow({ where: { id: p.id } })).active).toBe(true);
    expect((await notes(meera)).join()).not.toContain("couldn't be done");
    goTo("2027-01-05T09:00:00Z");
    await runDates(org, new Date());
    expect((await db.employee.findUniqueOrThrow({ where: { id: p.id } })).active).toBe(false);
  });

  it("a first day begins there first too", async () => {
    await setOfficeTimeZone(meera, { officeId: "TOKYO", timeZone: "Asia/Tokyo" });
    const here = await db.employee.create({ data: { id: randomUUID(), email: `${randomUUID()}@seven.test`, name: "Tom Hill", title: "Tester", role: "EMPLOYEE", departmentId: "MKT", location: "MAIN", active: false, startsOn: readDay("2027-01-05") } });
    const p = await db.employee.create({ data: { id: randomUUID(), email: `${randomUUID()}@seven.test`, name: "Yui Sato", title: "Tester", role: "EMPLOYEE", departmentId: "MKT", location: "TOKYO", active: false, startsOn: readDay("2027-01-05") } });
    await runDates(org, at("2027-01-04T14:00:00Z"));
    expect((await notes(meera)).join()).not.toContain("couldn't be done"); // not even tried yet
    expect((await db.employee.findUniqueOrThrow({ where: { id: p.id } })).active).toBe(false);
    goTo("2027-01-04T16:00:00Z");
    await runDates(org, new Date());
    expect((await db.employee.findUniqueOrThrow({ where: { id: p.id } })).active).toBe(true);
    expect((await db.employee.findUniqueOrThrow({ where: { id: here.id } })).active).toBe(false); // still the 4th here
    expect((await notes(meera)).join()).not.toContain("Tom Hill");
  });

  it("refuses a time zone that doesn't exist, and can go back to the company's", async () => {
    expect((await setOfficeTimeZone(meera, { officeId: "TOKYO", timeZone: "Mars/Base" })).ok).toBe(false);
    expect((await setOfficeTimeZone(meera, { officeId: "NOWHERE", timeZone: "UTC" })).ok).toBe(false);
    await setOfficeTimeZone(meera, { officeId: "TOKYO", timeZone: "Asia/Tokyo" });
    await setOfficeTimeZone(meera, { officeId: "TOKYO", timeZone: null });
    expect(isoDay(await todayAt(db, "TOKYO", at("2027-01-04T16:00:00Z")))).toBe("2027-01-04");
  });
});

describe("what Stage 5 built, now with the company's own days", () => {
  it("a stand-in's days begin and end where the company is", async () => {
    await setTimeZone(meera, "Asia/Kolkata");
    expect((await setStandIn(meera, { employeeId: boss.id, standInId: sam.id, from: "2027-01-05", until: "2027-01-05" })).ok).toBe(true);
    const rahul = await db.employee.findUniqueOrThrow({ where: { id: boss.id }, ...withStandIn });
    const standIn = (when: string) => standInOf(rahul, at(when))?.id ?? null;
    expect([standIn("2027-01-04T18:00:00Z"), standIn("2027-01-04T19:00:00Z"), standIn("2027-01-05T18:00:00Z"), standIn("2027-01-05T19:00:00Z")]).toEqual([null, sam.id, sam.id, null]);
    // The Approvals list goes by the same day.
    await open({ status: "AWAITING_APPROVAL", approverId: boss.id });
    const samNow = (await loadUser({ id: sam.id }))!;
    const list = (when: string) => db.ticket.count({ where: decidesFor(samNow, at(when)) });
    expect([await list("2027-01-04T18:00:00Z"), await list("2027-01-04T19:00:00Z"), await list("2027-01-05T19:00:00Z")]).toEqual([0, 1, 0]);
  });

  it("reminders wait for the holidays to end", async () => {
    await addHoliday(meera, { name: "Break", from: "2027-01-05", until: "2027-01-06" });
    await open({ status: "AWAITING_APPROVAL", approverId: boss.id });
    for (const when of ["2027-01-06T10:00:00Z", "2027-01-07T10:00:00Z"]) await remindWaiting(org, at(when));
    expect(await notes(boss)).toEqual([]);
    await remindWaiting(org, at("2027-01-08T10:00:00Z"));
    expect(await notes(boss)).toHaveLength(1);
    expect((await notes(boss))[0]).toContain("waiting 2 working days");
  });

  it("reminders keep to the company's own hours", async () => {
    await setWorkHours(meera, { days: [0, 1, 2, 3, 4], from: "06:00", until: "08:00" });
    await open({ status: "AWAITING_APPROVAL", approverId: boss.id });
    await remindWaiting(org, at("2027-01-08T07:00:00Z")); // Friday, now a day off
    await remindWaiting(org, at("2027-01-10T10:00:00Z")); // Sunday, after closing
    expect(await notes(boss)).toEqual([]);
    await remindWaiting(org, at("2027-01-10T07:00:00Z"));
    expect(await notes(boss)).toHaveLength(1);
  });
});
