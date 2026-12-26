// Work the app does by itself. instrumentation.ts calls tick() every minute while the server runs.
//
//   DATES      first days and last days: gives and removes access
//   REMINDERS  reminds whoever has kept a request waiting
//   TICKET_TIMES  warns IT before a ticket's time limit, and says when it has passed
//   INVITES    reminds people who haven't used their invite
//   AUDIT      checks that nobody changed or removed audit records
//   EMAIL      sends the emails that are waiting
//
// Every company has its own row for each job, so one company's trouble never stops another's. A job runs when
// nextRunAt has passed: after the server was off, it simply runs as soon as it's back. What a job does is
// always "what should be true by now?", never "what happens at this minute?", so a missed run loses nothing.
//
// The jobs look across companies only to list them. Each one then works through dbFor().

import type { CurrentUser } from "@/lib/auth/load-user";
import { allCompaniesDb, dbFor, isUniqueClash } from "@/lib/db";
import { deliverEmails } from "@/lib/email";
import { watchAudit } from "./audit";
import { runDates } from "./dates";
import { JOBS, type JobName } from "./names";
import { warnTickets } from "./ticket-times";
import { remindInvited, remindWaiting } from "./reminders";

type Org = CurrentUser["org"];
type Work = (org: Org, now: Date) => Promise<void>;
const WORK: Record<JobName, Work> = { DATES: runDates, REMINDERS: remindWaiting, TICKET_TIMES: warnTickets, INVITES: remindInvited, AUDIT: watchAudit, EMAIL: deliverEmails };

/** How long one run may take before another server may assume this one stopped. */
const LOCK_MS = 15 * 60_000;

/** Runs one job for one company, if it's due and nobody else is running it. True if it ran. */
export async function runJob(org: Org, name: JobName, now = new Date(), work: Work = WORK[name]) {
  const db = dbFor(org.id);
  if (!(await db.job.findFirst({ where: { name } }))) {
    await db.job.create({ data: { name, nextRunAt: now } }).catch((err) => { if (!isUniqueClash(err)) throw err; });
  }
  const until = new Date(+now + LOCK_MS);
  const mine = await db.job.updateMany({ where: { name, nextRunAt: { lte: now }, OR: [{ runningUntil: null }, { runningUntil: { lte: now } }] }, data: { runningUntil: until } });
  if (mine.count !== 1) return false;
  let problem: string | null = null;
  try {
    await work(org, now);
  } catch (err) {
    console.error(`[jobs] ${name}`, err instanceof Error ? err.message : err);
    problem = "The last run didn't finish. It will be tried again.";
  }
  // Only if it's still ours: if this took too long, another server has it now.
  await db.job.updateMany({ where: { name, runningUntil: until }, data: { runningUntil: null, lastRunAt: now, problem, nextRunAt: new Date(+now + JOBS[name].everyMinutes * 60_000 - 5000) } });
  return true;
}

let ticking = false;
/** Everything that's due, for every company, one after another. */
export async function tick(now = new Date()) {
  if (ticking) return; // the last one is still busy
  ticking = true;
  try {
    for (const org of await allCompaniesDb.organization.findMany({ select: { id: true, name: true }, orderBy: { createdAt: "asc" } })) {
      for (const name of Object.keys(JOBS) as JobName[]) {
        await runJob(org, name, now).catch((err) => console.error(`[jobs] ${name}`, err instanceof Error ? err.message : err));
      }
    }
  } finally {
    ticking = false;
  }
}
