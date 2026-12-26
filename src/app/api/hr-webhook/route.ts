// A company's HR system (Workday, Keka...) tells us someone joined, changed job or left.
// HR is the source of truth for who works here; this applies the same JML rules as the People page.
//
//   POST /api/hr-webhook
//   Authorization: Bearer <the company's HR key, made on the Settings page>
//   { "eventId": "hr-2041", "event": "employee.role_changed", "email": "arjun.mehta@acme.test", "title": "Team Lead", "role": "MANAGER" }
//
// The key belongs to one company, so an event can only reach that company's people, whatever email it names.
// It can't make anyone an IT admin. The same eventId is never carried out twice, so HR can safely send again.
//
// "startDate" on a joiner in the future: they get access on that day. "lastDay" on a leaver today or later: they
// keep access through that day. Both are days, "2027-01-05". Without them, or with a day that has passed, it happens now.
//
// Add "dryRun": true to get the preview without changing anything.

import { createHash } from "node:crypto";
import { z } from "zod";
import { companyForHrKey, withinMinuteLimit } from "@/lib/auth/hr-key";
import { dbFor, isUniqueClash, type OrgDb } from "@/lib/db";
import { ROLES } from "@/lib/domain";
import { isoDay, readDay, todayAt } from "@/lib/days";
import { applyJoin, applyLastDay, applyLeave, applyMove, hrSync, planJoin, planLastDay, planLeave, planMove, type JoinInput } from "@/lib/jml";

const MAX_BODY = 50_000;
const PER_MINUTE = 120; // calls from one company, previews included
const WRONG_KEYS_PER_MINUTE = 30; // from everyone together; a right key is never held back by these
const perHour = () => Number(process.env.HR_EVENTS_PER_HOUR) || 500; // changes for one company

const eventId = z.string().trim().min(1).max(100).optional();
const email = z.string().trim().toLowerCase().email().max(200);
const day = z.iso.date().nullable().optional();
const Event = z.discriminatedUnion("event", [
  z.object({
    event: z.literal("employee.joined"),
    name: z.string().max(100), email, title: z.string().max(100), role: z.enum(ROLES).default("EMPLOYEE"),
    department: z.string().max(20), managerEmail: email.nullable().optional(), location: z.string().max(40), startDate: day, lastDay: day,
    eventId, dryRun: z.boolean().optional(),
  }),
  z.object({
    // A promotion, transfer or location move: send only what changed.
    event: z.enum(["employee.role_changed", "employee.moved"]),
    email, title: z.string().max(100).optional(), role: z.enum(ROLES).optional(), department: z.string().max(20).optional(),
    managerEmail: email.nullable().optional(), location: z.string().max(40).optional(),
    newReportEmails: z.array(email).max(60).optional(),
    eventId, dryRun: z.boolean().optional(),
  }),
  z.object({ event: z.literal("employee.left"), email, lastDay: day, eventId, dryRun: z.boolean().optional() }),
]);

const reply = (status: number, body: object) => Response.json(body, { status });
const tooMany = (error: string, seconds: number) => Response.json({ error }, { status: 429, headers: { "Retry-After": String(seconds) } });

export async function POST(req: Request) {
  const org = await companyForHrKey(req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "");
  if (!org) {
    if (!withinMinuteLimit("wrong keys", WRONG_KEYS_PER_MINUTE)) return tooMany("Too many wrong keys. Try again in a minute.", 60);
    return reply(401, { error: "Wrong or missing HR key." });
  }
  if (!withinMinuteLimit(`org:${org.id}`, PER_MINUTE)) return tooMany("Too many calls. Try again in a minute.", 60);

  if (Number(req.headers.get("content-length")) > MAX_BODY) return reply(413, { error: "The event is too large." });
  const text = await req.text();
  if (text.length > MAX_BODY) return reply(413, { error: "The event is too large." });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return reply(400, { error: "The body must be JSON." });
  }
  const parsed = Event.safeParse(body);
  if (!parsed.success) return reply(400, { error: "Invalid event.", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
  const ev = parsed.data;
  const db = dbFor(org.id);

  if (ev.dryRun) return (await handle(db, org, ev)).response;
  if (!ev.eventId) return reply(400, { error: "Add an eventId: a different one for each event, and the same one when you send an event again." });

  const claim = await claimEvent(db, ev, createHash("sha256").update(text).digest("hex"));
  if ("answer" in claim) return claim.answer;
  const finish = (status: "DONE" | "REFUSED", detail: string) => db.hrEvent.update({ where: { id: claim.id }, data: { status, detail: detail.slice(0, 1000) } });
  try {
    const { response, done, detail } = await handle(db, org, ev);
    await finish(done ? "DONE" : "REFUSED", detail);
    return response;
  } catch (err) {
    // Changes are all-or-nothing, but if this came after them, the event stays STARTED and won't run again.
    console.error("[hr-webhook]", err instanceof Error ? err.message : err);
    return reply(500, { error: "Something went wrong. Check the person on the People page before sending this again with a new eventId." });
  }
}

type Ev = z.infer<typeof Event>;

/** Takes the event so only one call can carry it out, or answers for one we've seen before. */
async function claimEvent(db: OrgDb, ev: Ev, bodyHash: string): Promise<{ id: string } | { answer: Response }> {
  const seen = await db.hrEvent.findFirst({ where: { eventId: ev.eventId } });
  if (seen) {
    if (seen.bodyHash !== bodyHash) return { answer: reply(409, { error: "That eventId was already used for a different event." }) };
    if (seen.status === "DONE") return { answer: reply(200, { ok: true, repeated: true, changes: [] }) };
    // Refused earlier, e.g. because the manager wasn't added yet. It changed nothing, so it may be tried again.
    const again = seen.status === "REFUSED" && (await db.hrEvent.updateMany({ where: { id: seen.id, status: "REFUSED" }, data: { status: "STARTED" } })).count === 1;
    return again ? { id: seen.id } : { answer: reply(409, { error: "This event started but didn't finish. Check the person on the People page; to send it again, use a new eventId." }) };
  }
  const lastHour = await db.hrEvent.count({ where: { createdAt: { gte: new Date(Date.now() - 3_600_000) } } });
  if (lastHour >= perHour()) return { answer: tooMany(`More than ${perHour()} changes in an hour. Try again later.`, 600) };
  try {
    return await db.hrEvent.create({ data: { eventId: ev.eventId!, bodyHash, event: ev.event, email: ev.email, status: "STARTED" }, select: { id: true } });
  } catch (err) {
    if (isUniqueClash(err)) return { answer: reply(409, { error: "This event is being handled right now." }) };
    throw err;
  }
}

type Handled = { response: Response; done: boolean; detail: string };

async function handle(db: OrgDb, org: { id: string; name: string }, ev: Ev): Promise<Handled> {
  const hr = hrSync(org);
  const idOf = async (addr: string) => (await db.employee.findFirst({ where: { email: addr }, select: { id: true } }))?.id ?? null;
  const notFound = (addr: string): Handled => ({ response: reply(404, { error: `No employee with email ${addr}.` }), done: false, detail: `No employee with email ${addr}.` });
  // Every email named must belong to someone, so a typo can't silently drop a manager.
  const missing = async (addrs: (string | null | undefined)[]) => {
    for (const a of addrs) if (a && !(await idOf(a))) return a;
    return null;
  };

  if (ev.event === "employee.joined") {
    const gone = await missing([ev.managerEmail]);
    if (gone) return notFound(gone);
    // Someone HR already announced with a start date: this replaces what we knew about them.
    const coming = await db.employee.findFirst({ where: { email: ev.email, active: false, startsOn: { not: null } }, select: { id: true } });
    const input: JoinInput = { rejoinId: coming?.id, startsOn: ev.startDate, endsOn: ev.lastDay, name: ev.name, email: ev.email, title: ev.title, role: ev.role, departmentId: ev.department, managerId: ev.managerEmail ? await idOf(ev.managerEmail) : null, location: ev.location };
    return ev.dryRun ? preview(await planJoin(db, hr, input)) : result(await applyJoin(hr, input));
  }

  const employeeId = await idOf(ev.email);
  if (!employeeId) return notFound(ev.email);

  const here = ev.event === "employee.left" && ev.lastDay ? await db.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { location: true } }) : null;
  if (ev.event === "employee.left" && ev.lastDay && here && readDay(ev.lastDay)! >= (await todayAt(db, here.location))) {
    const input = { employeeId, endsOn: ev.lastDay };
    return ev.dryRun ? preview(await planLastDay(db, hr, input)) : result(await applyLastDay(hr, input));
  }
  if (ev.event === "employee.left") return ev.dryRun ? preview(await planLeave(db, hr, { employeeId })) : result(await applyLeave(hr, { employeeId }));

  const gone = await missing([ev.managerEmail, ...(ev.newReportEmails ?? [])]);
  if (gone) return notFound(gone);
  const now = await db.employee.findUniqueOrThrow({ where: { id: employeeId } });
  const input = {
    employeeId,
    title: ev.title ?? now.title,
    role: ev.role ?? (now.role as (typeof ROLES)[number]),
    departmentId: ev.department ?? now.departmentId,
    managerId: ev.managerEmail === undefined ? now.managerId : ev.managerEmail ? await idOf(ev.managerEmail) : null,
    location: ev.location,
    newReportIds: ev.newReportEmails ? ((await Promise.all(ev.newReportEmails.map(idOf))) as string[]) : undefined,
  };
  if (!now.active && now.startsOn) {
    const join: JoinInput = { ...input, location: input.location ?? now.location, name: now.name, email: now.email, rejoinId: now.id, startsOn: isoDay(now.startsOn), endsOn: now.endsOn && isoDay(now.endsOn) };
    return ev.dryRun ? preview(await planJoin(db, hr, join)) : result(await applyJoin(hr, join));
  }
  return ev.dryRun ? preview(await planMove(db, hr, input)) : result(await applyMove(hr, input));
}

function preview(p: { errors: string[]; changes: string[] }): Handled {
  const ok = p.errors.length === 0;
  return { response: reply(ok ? 200 : 422, { dryRun: true, ok, errors: p.errors, changes: p.changes }), done: false, detail: "" };
}
function result(r: { ok: boolean; message: string; changes: string[] }): Handled {
  return { response: reply(r.ok ? 200 : 422, { ok: r.ok, ...(r.ok ? { changes: r.changes } : { errors: [r.message] }) }), done: r.ok, detail: r.ok ? r.changes.join("; ") : r.message };
}
