// Simulates the HR system (Workday, Keka...) telling us someone joined, changed job or left.
// HR is the source of truth for who works here; this applies the same JML rules as the People page.
//
//   POST /api/hr-webhook
//   Authorization: Bearer <HR_WEBHOOK_SECRET>
//   { "event": "employee.role_changed", "email": "arjun.mehta@acme.test", "title": "Team Lead", "role": "MANAGER" }
//
// Add "dryRun": true to get the preview without changing anything.

import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { db } from "@/lib/db";
import { LOCATIONS, ROLES } from "@/lib/domain";
import { HR_SYNC, applyJoin, applyLeave, applyMove, planJoin, planLeave, planMove } from "@/lib/jml";

const email = z.string().trim().toLowerCase().email().max(200);
const Event = z.discriminatedUnion("event", [
  z.object({
    event: z.literal("employee.joined"),
    name: z.string().max(100), email, title: z.string().max(100), role: z.enum(ROLES).default("EMPLOYEE"),
    department: z.string().max(20), managerEmail: email.nullable().optional(), location: z.enum(LOCATIONS),
    dryRun: z.boolean().optional(),
  }),
  z.object({
    // A promotion, transfer or location move: send only what changed.
    event: z.enum(["employee.role_changed", "employee.moved"]),
    email, title: z.string().max(100).optional(), role: z.enum(ROLES).optional(), department: z.string().max(20).optional(),
    managerEmail: email.nullable().optional(), location: z.enum(LOCATIONS).optional(),
    newReportEmails: z.array(email).max(60).optional(),
    dryRun: z.boolean().optional(),
  }),
  z.object({ event: z.literal("employee.left"), email, dryRun: z.boolean().optional() }),
]);

function authorized(req: Request) {
  const secret = process.env.HR_WEBHOOK_SECRET;
  if (!secret) return "disabled";
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b) ? "ok" : "denied";
}

const reply = (status: number, body: object) => Response.json(body, { status });

async function idOf(addr: string) {
  return (await db.employee.findUnique({ where: { email: addr }, select: { id: true } }))?.id ?? null;
}

export async function POST(req: Request) {
  const auth = authorized(req);
  if (auth === "disabled") return reply(503, { error: "HR sync is turned off. Set HR_WEBHOOK_SECRET to turn it on." });
  if (auth === "denied") return reply(401, { error: "Wrong or missing secret." });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return reply(400, { error: "The body must be JSON." });
  }
  const parsed = Event.safeParse(body);
  if (!parsed.success) return reply(400, { error: "Invalid event.", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
  const ev = parsed.data;

  // Every email named must belong to someone, so a typo can't silently drop a manager.
  const missing = async (addrs: (string | null | undefined)[]) => {
    for (const a of addrs) if (a && !(await idOf(a))) return a;
    return null;
  };

  if (ev.event === "employee.joined") {
    const gone = await missing([ev.managerEmail]);
    if (gone) return reply(404, { error: `No employee with email ${gone}.` });
    const input = { name: ev.name, email: ev.email, title: ev.title, role: ev.role, departmentId: ev.department, managerId: ev.managerEmail ? await idOf(ev.managerEmail) : null, location: ev.location };
    if (ev.dryRun) return preview(await planJoin(db, HR_SYNC, input));
    return result(await applyJoin(HR_SYNC, input));
  }

  const employeeId = await idOf(ev.email);
  if (!employeeId) return reply(404, { error: `No employee with email ${ev.email}.` });

  if (ev.event === "employee.left") {
    if (ev.dryRun) return preview(await planLeave(db, HR_SYNC, { employeeId }));
    return result(await applyLeave(HR_SYNC, { employeeId }));
  }

  const gone = await missing([ev.managerEmail, ...(ev.newReportEmails ?? [])]);
  if (gone) return reply(404, { error: `No employee with email ${gone}.` });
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
  if (ev.dryRun) return preview(await planMove(db, HR_SYNC, input));
  return result(await applyMove(HR_SYNC, input));
}

function preview(p: { errors: string[]; changes: string[] }) {
  return reply(p.errors.length ? 422 : 200, { dryRun: true, ok: p.errors.length === 0, errors: p.errors, changes: p.changes });
}
function result(r: { ok: boolean; message: string; changes: string[] }) {
  return reply(r.ok ? 200 : 422, { ok: r.ok, ...(r.ok ? { changes: r.changes } : { errors: [r.message] }) });
}
