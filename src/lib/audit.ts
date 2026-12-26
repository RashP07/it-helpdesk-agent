// The audit log. Every row is written here, and nowhere else (ESLint checks that).
//
// Each row gets the company's next number and a seal: a fingerprint of everything in it, made with a key from
// AUTH_SECRET. Someone who edits the database can change a row but can't make a new seal for it, and a deleted
// row leaves a gap in the numbers. AuditHead holds the last number, sealed too. checkAudit() looks for all three.
//
// What it can't show: a change made by someone who also has the server's secret, and changes to rows
// from before rows were sealed. Those have no number.

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { dbFor, type OrgTx } from "@/lib/db";
import type { AuditOutcome } from "@/lib/domain";

export type AuditEntry = {
  actorId: string;
  action: string;
  /** Stored as JSON. `employeeId` in it is taken as the person this is about. */
  input: object | string;
  outcome: AuditOutcome;
  detail: string;
  /** The person it's about, when that isn't who did it. */
  subjectId?: string | null;
  requestId?: string | null;
  ticketId?: string | null;
  /** The company rule that decided it, in plain words, as it was at that moment. */
  rule?: string | null;
  /** Done by the agent: in which chat, by which model, with which version of its instructions. */
  conversationId?: string | null;
  model?: string | null;
  promptVersion?: string | null;
};

/** Everything the seal covers. */
export type AuditRow = {
  orgId: string; id: string; seq: number | null; actorId: string; subjectId: string | null; action: string; input: string; outcome: string; detail: string | null;
  createdAt: Date; requestId: string | null; ticketId: string | null; rule: string | null; conversationId: string | null; model: string | null; promptVersion: string | null;
  sealKey: string | null; seal: string | null;
};
type Head = { orgId: string; lastSeq: number; before: number; sealKey: string | null; seal: string | null };
/** Works with one company's transaction, and with the one that creates a company. */
type Tx = Pick<OrgTx, "auditLog" | "auditHead">;

// ---------------------------------------------------------------- Seals

let cached: { secret: string; key: Buffer; id: string } | undefined;
function sealingKey() {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET must be set to 32+ characters: it seals the audit log.");
  if (cached?.secret !== secret) {
    const key = createHmac("sha256", secret).update("audit log seal").digest();
    // Says which key sealed a row, so a new AUTH_SECRET doesn't look like tampering. It gives nothing away.
    cached = { secret, key, id: createHmac("sha256", key).update("name").digest("hex").slice(0, 8) };
  }
  return cached;
}
const stamp = (values: unknown[]) => {
  const { key, id } = sealingKey();
  return { sealKey: id, seal: createHmac("sha256", key).update(JSON.stringify(values)).digest("base64url") };
};
const sealRow = (r: Omit<AuditRow, "sealKey" | "seal">) =>
  stamp(["row", r.orgId, r.id, r.seq, r.actorId, r.subjectId, r.action, r.input, r.outcome, r.detail, +r.createdAt, r.requestId, r.ticketId, r.rule, r.conversationId, r.model, r.promptVersion]);
const sealHead = (h: Omit<Head, "sealKey" | "seal">) => stamp(["head", h.orgId, h.lastSeq, h.before]);
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** OLD: from before rows were sealed. OTHER_KEY: sealed with an earlier AUTH_SECRET, so it can't be checked now. */
export type SealState = "OK" | "CHANGED" | "OLD" | "OTHER_KEY";
export function sealState(r: AuditRow): SealState {
  if (r.seq === null) return "OLD";
  if (!r.seal || !r.sealKey) return "CHANGED";
  if (r.sealKey !== sealingKey().id) return "OTHER_KEY";
  return same(sealRow(r).seal, r.seal) ? "OK" : "CHANGED";
}

// ---------------------------------------------------------------- Writing

/** `before` when the counter was missing although there were numbered rows: someone removed it. */
const LOST = -1;

function subjectOf(input: object | string) {
  const id = typeof input === "object" && "employeeId" in input ? input.employeeId : null;
  return typeof id === "string" ? id : null;
}

/** Adds a row. Must run inside a transaction: the one that makes the change, so both are saved or neither is. */
export async function writeAudit(c: Tx, orgId: string, e: AuditEntry): Promise<AuditRow> {
  if (!(await c.auditHead.findUnique({ where: { orgId } }))) {
    const top = await c.auditLog.findFirst({ where: { orgId, seq: { not: null } }, orderBy: { seq: "desc" }, select: { seq: true } });
    await c.auditHead.create({ data: { orgId, lastSeq: top?.seq ?? 0, before: top ? LOST : await c.auditLog.count({ where: { orgId, seq: null } }) } });
  }
  const head = await c.auditHead.update({ where: { orgId }, data: { lastSeq: { increment: 1 } } });
  await c.auditHead.update({ where: { orgId }, data: sealHead(head) });
  const row = {
    orgId, id: randomUUID(), seq: head.lastSeq, actorId: e.actorId, subjectId: e.subjectId ?? subjectOf(e.input),
    action: e.action, input: typeof e.input === "string" ? e.input : JSON.stringify(e.input), outcome: e.outcome, detail: e.detail.slice(0, 1000), createdAt: new Date(),
    requestId: e.requestId ?? null, ticketId: e.ticketId ?? null, rule: e.rule ?? null, conversationId: e.conversationId ?? null, model: e.model ?? null, promptVersion: e.promptVersion ?? null,
  };
  const sealed = { ...row, ...sealRow(row) };
  await c.auditLog.create({ data: sealed });
  return sealed;
}

/** Adds a row on its own, for something that changed nothing. */
export const writeAuditAlone = (orgId: string, e: AuditEntry) => dbFor(orgId).$transaction((tx) => writeAudit(tx, orgId, e), { maxWait: 10_000 });

/** Puts the result into a row that was written before the action ran. The only change ever made to a row. */
export async function finishAudit(started: AuditRow, result: Pick<AuditEntry, "outcome" | "detail" | "rule" | "requestId" | "ticketId">) {
  const data = { outcome: result.outcome, detail: result.detail.slice(0, 1000), rule: result.rule ?? null, requestId: result.requestId ?? null, ticketId: result.ticketId ?? null };
  await dbFor(started.orgId).auditLog.update({ where: { id: started.id }, data: { ...data, ...sealRow({ ...started, ...data }) } });
}

// ---------------------------------------------------------------- Checking

export type AuditCheck = {
  /** Rows whose seal was tested. */
  checked: number;
  changed: number;
  missing: number;
  /** The numbers of the first ones that are changed or missing. */
  numbers: number[];
  /** Rows without a number that weren't there when numbering began (or, below zero, that have gone since). */
  odd: number;
  /** The counter itself was changed or removed. */
  counter: boolean;
  /** Rows that can't be tested: sealed with an earlier secret, or from before rows were sealed. */
  otherKey: number;
  old: number;
};
export const isClean = (c: AuditCheck) => !c.changed && !c.missing && !c.odd && !c.counter;
const SHOWN = 20;

/** Tests every row of one company and keeps the result for the Audit log page. */
export async function checkAudit(orgId: string, now = new Date()): Promise<AuditCheck> {
  const db = dbFor(orgId);
  const head = await db.auditHead.findUnique({ where: { orgId } });
  const c: AuditCheck = { checked: 0, changed: 0, missing: 0, numbers: [], odd: 0, counter: false, otherKey: 0, old: 0 };
  c.old = await db.auditLog.count({ where: { seq: null } });
  if (!head) {
    c.counter = (await db.auditLog.count({ where: { seq: { not: null } } })) > 0;
    if (c.counter) await db.auditHead.create({ data: { lastSeq: (await db.auditLog.aggregate({ _max: { seq: true } }))._max.seq ?? 0, before: LOST, checkedAt: now, result: JSON.stringify(c) } });
    return c;
  }
  const unsealed = !head.seal || !head.sealKey;
  c.counter = head.before === LOST || (unsealed ? head.lastSeq > 0 : head.sealKey === sealingKey().id && !same(sealHead(head).seal, head.seal!));
  if (head.before !== LOST) c.odd = c.old - head.before;

  const note = (n: number) => { if (c.numbers.length < SHOWN) c.numbers.push(n); };
  const gap = (from: number, to: number) => { // numbers after `from`, before `to`
    c.missing += Math.max(0, to - from - 1);
    for (let n = from + 1; n < to && c.numbers.length < SHOWN; n++) note(n);
  };
  let at = 0;
  for (;;) {
    // Rows written while this runs have higher numbers. They're for the next time.
    const rows = await db.auditLog.findMany({ where: { seq: { gt: at, lte: head.lastSeq } }, orderBy: { seq: "asc" }, take: 1000 });
    for (const r of rows) {
      gap(at, r.seq!);
      at = r.seq!;
      const state = sealState(r);
      if (state === "OTHER_KEY") c.otherKey++; else c.checked++;
      if (state === "CHANGED") { c.changed++; note(r.seq!); }
    }
    if (rows.length < 1000) break;
  }
  gap(at, head.lastSeq + 1);
  await db.auditHead.update({ where: { orgId }, data: { checkedAt: now, result: JSON.stringify(c) } });
  return c;
}

/** The last check, or null if there hasn't been one. */
export async function lastCheck(orgId: string): Promise<{ at: Date; check: AuditCheck } | null> {
  const h = await dbFor(orgId).auditHead.findUnique({ where: { orgId } });
  return h?.checkedAt && h.result ? { at: h.checkedAt, check: JSON.parse(h.result) as AuditCheck } : null;
}

/** What's wrong, one line each. Empty when all is well. */
export function auditProblems(c: AuditCheck): string[] {
  const n = (count: number, one: string, many: string) => `${count.toLocaleString("en-IN")} ${count === 1 ? one : many}`;
  return [
    c.changed ? `${n(c.changed, "record was", "records were")} changed after being saved.` : "",
    c.missing ? `${n(c.missing, "record is", "records are")} missing.` : "",
    c.odd > 0 ? `${n(c.odd, "record", "records")} without a number ${c.odd === 1 ? "was" : "were"} added.` : "",
    c.odd < 0 ? `${n(-c.odd, "older record is", "older records are")} missing.` : "",
    c.counter ? "The number of records was changed or removed, so missing records may not all be found." : "",
  ].filter(Boolean);
}
