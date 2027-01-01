// Reading the audit log: search, the story of one request, and the file for an auditor. Only for people who may
// open the Audit log page.
//
// Chats are private. Nothing here shows what someone wrote to the agent or what it looked up for them, only that
// an action came from a chat. `input` holds such text, so it's never shown or put in the file.

import { sealState, writeAuditAlone, type AuditRow, type SealState } from "@/lib/audit";
import { statusText } from "@/lib/approvals";
import type { CurrentUser } from "@/lib/auth/load-user";
import { withStandIn } from "@/lib/cover";
import { addDays, isoDay, readDay, zoneOf } from "@/lib/days";
import { dbFor, type OrgDb, type Prisma } from "@/lib/db";
import { canOpenPage } from "@/lib/permissions";
import { ticketStatus } from "@/lib/tickets";
import { startOfDay } from "@/lib/work-time";

// Several records can share one millisecond, so their number decides. The id is for records from before the numbers.
const OLDEST_FIRST = [{ createdAt: "asc" as const }, { seq: "asc" as const }, { id: "asc" as const }];
const NEWEST_FIRST = [{ createdAt: "desc" as const }, { seq: "desc" as const }, { id: "desc" as const }];

// ---------------------------------------------------------------- Plain words

export const KINDS = { access: "App access", tickets: "Tickets", people: "People and sign-in", devices: "Devices", settings: "Settings", content: "Articles and feedback", audit: "This log", lookups: "Looking things up" } as const;
export type Kind = keyof typeof KINDS;

/** Every action in the log. One that's missing here is still shown, by its own name. A test checks that none is. */
export const ACTIONS: Record<string, { label: string; kind: Kind }> = {
  request_access: { label: "Asked for an app", kind: "access" },
  approve_request: { label: "Approved an app", kind: "access" },
  deny_request: { label: "Denied an app", kind: "access" },
  access_record: { label: "Recorded that someone has an app", kind: "access" },
  access_remove: { label: "Removed an app", kind: "access" },
  upload_access: { label: "Uploaded who has which app", kind: "access" },
  create_ticket: { label: "Opened a ticket", kind: "tickets" },
  request_mfa_reset: { label: "Asked for an MFA reset", kind: "tickets" },
  approve_ticket: { label: "Approved a ticket", kind: "tickets" },
  deny_ticket: { label: "Denied a ticket", kind: "tickets" },
  start_ticket: { label: "Started on a ticket", kind: "tickets" },
  complete_ticket: { label: "Finished a ticket", kind: "tickets" },
  refuse_ticket: { label: "Closed a ticket without doing it", kind: "tickets" },
  hold_ticket: { label: "Put a ticket on hold", kind: "tickets" },
  resume_ticket: { label: "Continued a ticket", kind: "tickets" },
  ticket_priority: { label: "Changed a ticket's priority", kind: "tickets" },
  jml_join: { label: "Added a new joiner", kind: "people" },
  jml_rejoin: { label: "Brought someone back", kind: "people" },
  jml_move: { label: "Changed someone's job", kind: "people" },
  jml_leave: { label: "Offboarded someone", kind: "people" },
  jml_last_day: { label: "Changed a last day", kind: "people" },
  person_edit: { label: "Changed someone's details", kind: "people" },
  upload_people: { label: "Uploaded a list of people", kind: "people" },
  fix_managers: { label: "Set missing managers", kind: "people" },
  fix_dismiss: { label: "Closed things to fix", kind: "people" },
  stand_in_set: { label: "Chose a stand-in", kind: "people" },
  stand_in_clear: { label: "Removed a stand-in", kind: "people" },
  invite_create: { label: "Made an invite link", kind: "people" },
  invite_many: { label: "Invited people", kind: "people" },
  first_sign_in: { label: "Signed in for the first time", kind: "people" },
  invite_accept: { label: "Connected their account", kind: "people" },
  sign_in_reset: { label: "Signed someone out everywhere", kind: "people" },
  company_create: { label: "Created the company", kind: "settings" },
  upload_devices: { label: "Uploaded a list of devices", kind: "devices" },
  fix_owners: { label: "Set missing device owners", kind: "devices" },
  device_add: { label: "Added a device", kind: "devices" },
  device_edit: { label: "Changed a device", kind: "devices" },
  device_remove: { label: "Removed a device", kind: "devices" },
  settings_office_add: { label: "Added an office", kind: "settings" },
  settings_office_remove: { label: "Removed an office", kind: "settings" },
  settings_department_add: { label: "Added a department", kind: "settings" },
  settings_department_remove: { label: "Removed a department", kind: "settings" },
  settings_app_save: { label: "Changed an app's rules", kind: "settings" },
  settings_app_remove: { label: "Removed an app from the list", kind: "settings" },
  settings_admin: { label: "Changed who is an admin", kind: "settings" },
  settings_backup_approver: { label: "Changed the backup approver", kind: "settings" },
  settings_time_zone: { label: "Changed the time zone", kind: "settings" },
  settings_office_time_zone: { label: "Changed an office's time zone", kind: "settings" },
  settings_work_hours: { label: "Changed the working hours", kind: "settings" },
  settings_holiday_add: { label: "Added a holiday", kind: "settings" },
  settings_holiday_remove: { label: "Removed a holiday", kind: "settings" },
  settings_time_limits: { label: "Changed the ticket time limits", kind: "settings" },
  settings_hr_key: { label: "Made an HR key", kind: "settings" },
  settings_hr_key_remove: { label: "Removed the HR key", kind: "settings" },
  setup_skip: { label: "Changed the setup checklist", kind: "settings" },
  article_add: { label: "Added a help article", kind: "content" },
  article_edit: { label: "Changed a help article", kind: "content" },
  article_delete: { label: "Deleted a help article", kind: "content" },
  review_feedback: { label: "Dealt with feedback", kind: "content" },
  audit_download: { label: "Downloaded the audit log", kind: "audit" },
  get_my_profile: { label: "Looked up their profile", kind: "lookups" },
  list_apps: { label: "Looked at the app list", kind: "lookups" },
  list_my_requests: { label: "Looked at their requests", kind: "lookups" },
  list_my_tickets: { label: "Looked at their tickets", kind: "lookups" },
  check_my_devices: { label: "Looked at their devices", kind: "lookups" },
  list_pending_approvals: { label: "Looked at what's waiting for them", kind: "lookups" },
  start_fix: { label: "Started checks from a help article", kind: "lookups" },
  answer_fix_step: { label: "Went through a check", kind: "lookups" },
  search_docs: { label: "Searched the help articles", kind: "lookups" },
};
/** Changes made by the app itself have the source after a colon: "jml_leave:schedule". */
const SOURCES: Record<string, string> = { hr_sync: "HR system", schedule: "The app, by itself" };

export function actionLabel(action: string) {
  const name = action.split(":")[0];
  return ACTIONS[name]?.label ?? name.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
}
/** Who did it. For the HR system and dates the row names the person it was done to. */
export const doneBy = (r: { action: string; actor: { name: string } }) => SOURCES[r.action.split(":")[1]] ?? r.actor.name;

export type Tone = "ok" | "warning" | "danger" | "neutral";
const OUTCOMES: Record<string, { text: string; tone: Tone }> = {
  SUCCESS: { text: "Done", tone: "ok" }, APPROVED: { text: "Approved", tone: "ok" }, PENDING_APPROVAL: { text: "Waiting", tone: "warning" },
  DENIED: { text: "Denied", tone: "danger" }, DENIED_BY_POLICY: { text: "Not allowed", tone: "danger" }, ERROR: { text: "Failed", tone: "danger" }, STARTED: { text: "Not finished", tone: "warning" },
};
export const outcomeOf = (outcome: string) => OUTCOMES[outcome] ?? { text: outcome, tone: "neutral" as Tone };

/** "26 Dec 2026, 14:05" */
export const sayWhen = (zone: string, at: Date) => at.toLocaleString("en-GB", { timeZone: zone, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

// ---------------------------------------------------------------- Search

export const RESULTS = { done: ["SUCCESS", "APPROVED"], waiting: ["PENDING_APPROVAL"], refused: ["DENIED", "DENIED_BY_POLICY"], failed: ["ERROR", "STARTED"] };
export type Filters = { q: string; person: string; kind: Kind | "changes" | ""; result: keyof typeof RESULTS | ""; from: string; to: string };
type Params = Record<string, string | string[] | undefined>;

/** From the address bar. Anything odd is left out. */
export function readFilters(p: Params): Filters {
  const one = (key: string) => (typeof p[key] === "string" ? (p[key] as string).trim() : "");
  const day = (key: string) => (readDay(one(key)) ? one(key) : "");
  const pick = <T extends string>(value: string, ok: boolean) => (ok ? (value as T) : "");
  let [from, to] = [day("from"), day("to")];
  if (from && to && from > to) [from, to] = [to, from];
  return {
    q: one("q").slice(0, 100), person: one("person").slice(0, 64), from, to,
    kind: pick(one("kind"), one("kind") === "changes" || Object.hasOwn(KINDS, one("kind"))), result: pick(one("result"), Object.hasOwn(RESULTS, one("result"))),
  };
}
export const toParams = (f: Filters, more: Record<string, string> = {}) => new URLSearchParams(Object.entries({ ...f, ...more }).filter(([, v]) => v)).toString();

const named = (kind: Kind) => Object.keys(ACTIONS).filter((a) => ACTIONS[a].kind === kind);
const isAction = (names: string[]): Prisma.AuditLogWhereInput[] => [{ action: { in: names } }, ...names.filter((n) => n.startsWith("jml_")).map((n) => ({ action: { startsWith: `${n}:` } }))];
/** Rows from before `subjectId` was kept name the person in the input. */
const about = (id: string): Prisma.AuditLogWhereInput[] => [{ actorId: id }, { subjectId: id }, { seq: null, input: { contains: `"employeeId":${JSON.stringify(id)}` } }];

async function whereFor(db: OrgDb, f: Filters): Promise<Prisma.AuditLogWhereInput> {
  const and: Prisma.AuditLogWhereInput[] = [];
  if (f.kind === "changes") and.push({ action: { notIn: named("lookups") } });
  else if (f.kind) and.push({ OR: isAction(named(f.kind)) });
  if (f.result) and.push({ outcome: { in: RESULTS[f.result] } });
  if (f.person) and.push({ OR: about(f.person) });
  if (f.from || f.to) {
    const zone = await zoneOf(db);
    and.push({ createdAt: { ...(f.from && { gte: startOfDay(zone, readDay(f.from)!) }), ...(f.to && { lt: startOfDay(zone, addDays(readDay(f.to)!, 1)) }) } });
  }
  if (f.q) {
    const people = await db.employee.findMany({ where: { OR: [{ name: { contains: f.q } }, { email: { contains: f.q.toLowerCase() } }] }, select: { id: true }, orderBy: { name: "asc" }, take: 200 });
    const ids = people.map((p) => p.id);
    and.push({ OR: [{ detail: { contains: f.q } }, { rule: { contains: f.q } }, ...(ids.length ? [{ actorId: { in: ids } }, { subjectId: { in: ids } }] : [])] });
  }
  return { AND: and };
}

const mayRead = (user: CurrentUser) => {
  if (!canOpenPage(user, "audit")) throw new Error("Only IT admins and company admins can read the audit log.");
  return dbFor(user.org.id);
};
const withActor = { actor: { select: { name: true, email: true } } } as const;
type Row = AuditRow & { actor: { name: string; email: string } };

async function namesOf(db: OrgDb, rows: { subjectId: string | null }[]) {
  const ids = [...new Set(rows.flatMap((r) => r.subjectId ?? []))];
  const people = ids.length ? await db.employee.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : [];
  return new Map(people.map((p) => [p.id, p]));
}
/** The person it was about, unless they did it themselves. */
const subjectIn = (names: Awaited<ReturnType<typeof namesOf>>, r: Row) => (r.subjectId && (r.subjectId !== r.actorId || r.action.includes(":")) ? names.get(r.subjectId) ?? null : null);

/** One page of the log, newest first. */
export async function searchAudit(user: CurrentUser, f: Filters, page: number, size: number) {
  const db = mayRead(user);
  const where = await whereFor(db, f);
  const total = await db.auditLog.count({ where });
  const at = Math.min(page, Math.max(1, Math.ceil(total / size)));
  const rows = await db.auditLog.findMany({ where, include: withActor, orderBy: NEWEST_FIRST, skip: (at - 1) * size, take: size });
  const names = await namesOf(db, rows);
  return { total, page: at, rows: rows.map((r) => ({ ...r, about: subjectIn(names, r)?.name ?? null, state: sealState(r) })) };
}

// ---------------------------------------------------------------- The file

const SEAL_WORDS: Record<SealState, string> = { OK: "Yes", CHANGED: "NO: changed after it was saved", OLD: "Can't be checked: saved before checks began", OTHER_KEY: "Can't be checked: the app's secret was changed since" };

/** One cell. Text that a spreadsheet would run as a formula gets a quote mark in front. */
export function cell(value: string | number | null) {
  const text = String(value ?? "");
  const safe = typeof value === "string" && /^[\s]*[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** The rows that match, oldest first, as a CSV file. It reads as it goes, so a long log is fine. The download itself is recorded. */
export async function auditFile(user: CurrentUser, f: Filters, now = new Date()) {
  const db = mayRead(user);
  const zone = await zoneOf(db);
  const where = { AND: [await whereFor(db, f), { createdAt: { lte: now } }] };
  const total = await db.auditLog.count({ where });
  const used = Object.fromEntries(Object.entries(f).filter(([, v]) => v));
  await writeAuditAlone(user.org.id, { actorId: user.id, action: "audit_download", input: used, outcome: "SUCCESS", detail: `Downloaded ${total.toLocaleString("en-IN")} ${total === 1 ? "record" : "records"} from the audit log${Object.keys(used).length ? ", with filters" : ""}.` });

  async function* lines() {
    yield `\uFEFF${["Number", `Time (${zone})`, "Exact time (UTC)", "Done by", "Email", "About", "About (email)", "Action", "Result", "Details", "Rule", "AI model", "AI instructions", "Unchanged"].map(cell).join(",")}\r\n`;
    let last: string | null = null;
    for (;;) {
      const rows: Row[] = await db.auditLog.findMany({ where, include: withActor, orderBy: OLDEST_FIRST, take: 400, ...(last && { cursor: { id: last }, skip: 1 }) });
      const names = await namesOf(db, rows);
      yield rows.map((r) => {
        const who = subjectIn(names, r);
        const system = r.action.includes(":");
        return [r.seq, sayWhen(zone, r.createdAt), r.createdAt.toISOString(), doneBy(r), system ? "" : r.actor.email, who?.name ?? "", who?.email ?? "", actionLabel(r.action), outcomeOf(r.outcome).text, r.detail, r.rule, r.model, r.promptVersion, SEAL_WORDS[sealState(r)]].map(cell).join(",") + "\r\n";
      }).join("");
      if (rows.length < 400) return;
      last = rows[rows.length - 1].id;
    }
  }
  return { name: `audit-log-${isoDay(now)}.csv`, total, lines: lines() };
}

// ---------------------------------------------------------------- The story of one request

export type Step = {
  key: string; at: Date; title: string; status: "done" | "running" | "failed" | "pending"; text: string | null; rule: string | null;
  /** The audit row it comes from. Null: worked out from the request itself, because there's no row for it. */
  record: { seq: number | null; state: SealState; chat: boolean; model: string | null; promptVersion: string | null } | null;
};
export type Story = { title: string; person: { id: string; name: string } | null; reason: string | null; steps: Step[]; now: { text: string; tone: Tone } | null };

const STATUS: Record<string, Step["status"]> = { DENIED: "failed", DENIED_BY_POLICY: "failed", ERROR: "failed", STARTED: "pending" };
const stepFrom = (r: Row): Step => ({
  key: r.id, at: r.createdAt, title: `${doneBy(r)}: ${actionLabel(r.action).replace(/^./, (c) => c.toLowerCase())}${r.outcome === "DENIED_BY_POLICY" ? " (not allowed)" : r.outcome === "ERROR" ? " (failed)" : ""}`,
  status: STATUS[r.outcome] ?? "done", text: r.detail, rule: r.rule,
  record: { seq: r.seq, state: sealState(r), chat: !!r.conversationId, model: r.model, promptVersion: r.promptVersion },
});
const guessed = (key: string, at: Date, title: string, status: Step["status"] = "done", text: string | null = null): Step => ({ key, at, title, status, text, rule: null, record: null });
const inOrder = (steps: Step[]) => steps.sort((a, b) => +a.at - +b.at || (a.record?.seq ?? 0) - (b.record?.seq ?? 0));
const CLOSERS = ["complete_ticket", "refuse_ticket", "deny_ticket", "access_remove"];
const worked = (r: Row) => r.outcome !== "DENIED_BY_POLICY" && r.outcome !== "ERROR";

/** `entry` is one audit row: if it belongs to a request or a ticket, this gives that whole story. */
export async function storyOf(user: CurrentUser, by: { request?: string; ticket?: string; entry?: string }): Promise<Story | null> {
  const db = mayRead(user);
  if (by.request) return requestStory(db, by.request);
  if (by.ticket) return ticketStory(db, by.ticket);
  if (!by.entry) return null;
  const row = await db.auditLog.findUnique({ where: { id: by.entry }, include: withActor });
  if (!row) return null;
  const whole = (row.requestId && (await requestStory(db, row.requestId))) || (row.ticketId && (await ticketStory(db, row.ticketId)));
  if (whole) return whole;
  const person = subjectIn(await namesOf(db, [row]), row);
  return { title: actionLabel(row.action), person: person ? { id: person.id, name: person.name } : null, reason: null, steps: [stepFrom(row)], now: null };
}

/** The rows about a request or ticket. Older rows only name it in their input. */
const rowsAbout = (db: OrgDb, requestId: string | null, ticketId: string | null): Promise<Row[]> =>
  db.auditLog.findMany({
    where: { OR: [
      ...(requestId ? [{ requestId }, { seq: null, input: { contains: `"approvalId":${JSON.stringify(requestId)}` } }] : []),
      ...(ticketId ? [{ ticketId }, { seq: null, input: { contains: `"ticketId":${JSON.stringify(ticketId)}` } }] : []),
    ] },
    include: withActor, orderBy: OLDEST_FIRST, take: 200,
  });

async function requestStory(db: OrgDb, id: string): Promise<Story | null> {
  const a = await db.approval.findUnique({
    where: { id },
    include: { requester: true, app: true, approver: withStandIn, managerApprovedBy: true, decidedBy: true, installTicket: { include: { approver: withStandIn, assignee: true } } },
  });
  if (!a) return null;
  const [rows, grant] = await Promise.all([rowsAbout(db, a.id, a.installTicket?.id ?? null), db.grant.findUnique({ where: { employeeId_appId: { employeeId: a.requesterId, appId: a.appId } } })]);
  const steps = rows.map(stepFrom);
  const has = (test: (r: Row) => boolean) => rows.some((r) => worked(r) && test(r));
  const app = a.app.name;

  if (!has((r) => r.action === "request_access")) steps.push(guessed("asked", a.createdAt, `${a.requester.name}: asked for ${app}`));
  if (a.managerApprovedAt && !has((r) => r.action === "approve_request" && r.outcome === "PENDING_APPROVAL")) steps.push(guessed("first", a.managerApprovedAt, `${a.managerApprovedBy?.name ?? "The approver"}: approved ${app}`));
  if (a.decidedAt && !has((r) => (r.action === "approve_request" && r.outcome === "APPROVED") || r.action === "deny_request" || r.action === "access_record")) {
    const no = a.status === "DENIED";
    steps.push(guessed("decided", a.decidedAt, `${a.decidedBy?.name ?? "The app, by itself"}: ${no ? "closed the request" : `approved ${app}`}`, no ? "failed" : "done", no ? a.decisionNote : null));
  }
  const t = a.installTicket;
  if (t?.resolvedAt && !has((r) => CLOSERS.includes(r.action))) steps.push(guessed("closed", t.resolvedAt, `Ticket #${t.number}: ${ticketStatus(t).text.toLowerCase()}`, t.closedAs ? "failed" : "done", t.closeNote));

  const who = a.requester.name;
  const now: Story["now"] = a.status === "PENDING" ? { text: `${statusText(a)}. ${who} ${grant ? `has ${app}, but not because of this request` : `doesn't have ${app} yet`}.`, tone: "warning" }
    : grant ? { text: `${who} has ${app} now${grant.source === `APPROVAL:${a.id}` ? "" : ", but not because of this request"}.${t && !t.closedAs && grant.source === `APPROVAL:${a.id}` ? ` ${ticketStatus(t).text}.` : ""}`, tone: "ok" }
    : { text: a.status === "DENIED" ? `The request was closed, and ${who} doesn't have ${app}.` : `${who} doesn't have ${app} any more.`, tone: "neutral" };
  return { title: `${app} for ${who}`, person: { id: a.requesterId, name: who }, reason: a.reason, steps: inOrder(steps), now };
}

async function ticketStory(db: OrgDb, id: string): Promise<Story | null> {
  const t = await db.ticket.findUnique({ where: { id }, include: { requester: true, approver: withStandIn } });
  if (!t) return null;
  if (t.approvalId) return requestStory(db, t.approvalId);
  const rows = await rowsAbout(db, null, t.id);
  const steps = rows.map(stepFrom);
  const has = (names: string[]) => rows.some((r) => worked(r) && names.includes(r.action));
  if (!has(["create_ticket", "request_mfa_reset", "request_access"])) steps.push(guessed("opened", t.createdAt, `Ticket #${t.number} was opened`));
  if (t.approvedAt && !has(["approve_ticket"])) steps.push(guessed("approved", t.approvedAt, `${t.approver?.name ?? "The approver"}: approved the ticket`));
  if (t.resolvedAt && !has(CLOSERS)) steps.push(guessed("closed", t.resolvedAt, `Ticket #${t.number}: ${ticketStatus(t).text.toLowerCase()}`, t.closedAs ? "failed" : "done", t.closeNote));
  const { text, tone } = ticketStatus(t);
  return { title: `Ticket #${t.number}: ${t.title}`, person: { id: t.requesterId, name: t.requester.name }, reason: null, steps: inOrder(steps), now: { text: `${text}.`, tone: tone === "info" ? "warning" : tone } };
}

// ---------------------------------------------------------------- Why someone has an app

/** In a few words, from how the access was given. `request` is set when there's a story to read. */
export function whyHas(source: string): { text: string; request?: string } {
  if (source.startsWith("APPROVAL:")) return { text: "Approved request", request: source.slice(9) };
  return { text: { AUTO_APPROVED: "Low risk, so given when they asked", BIRTHRIGHT: "Comes with their department", RECORDED: "An admin recorded that they had it" }[source] ?? "Had it from the start" };
}
