// What the three uploads have in common: the plan shown before anything changes, questions asked once and
// remembered, finding a person, dates, and the "to fix" list.

import { createHash } from "node:crypto";
import type { OrgTx } from "@/lib/db";
import { EMAIL, same } from "@/lib/text";
import type { Mapping } from "./columns";
import type { Row } from "./read";

export type MatchKind = "DEPARTMENT" | "OFFICE" | "APP";
/** A name in the file we don't know. `answer` is an id, "new", "skip" (apps) or "" while it's open. */
export type Question = { key: string; kind: MatchKind; written: string; rows: number; answer: string; open: boolean; options: { value: string; label: string }[] };
export type Options = {
  answers: Record<string, string>;
  /** The person column has names instead of emails: use someone when exactly one person has that name. */
  byName: boolean;
  /** For dates like 03/04/2026. */
  dates: "DMY" | "MDY" | null;
};
export type Fix = { kind: "MANAGER" | "OWNER" | "ROW"; line: number; about: string; written: string; problem: string; employeeId?: string; serial?: string };

export type Preview = {
  /** Nothing can be brought in until these are settled. */
  problems: string[];
  /** The headline: "980 new", "12 changed"… */
  counts: { label: string; n: number }[];
  questions: Question[];
  /** Names were written instead of emails, and this many fit exactly one person. */
  names: number;
  askDates: boolean;
  lists: { title: string; tone: "info" | "warning" | "neutral"; lines: string[]; total: number }[];
  /** How many rows the button brings in. */
  ready: number;
  /** Changes when the plan changes. Confirming a plan that has changed since is refused. */
  fingerprint: string;
};

export type Input = { fileName: string; rows: Row[]; mapping: Mapping; options: Options };

export const list = (title: string, tone: "info" | "warning" | "neutral", lines: string[]) => ({ title, tone, lines: lines.slice(0, 100), total: lines.length });
export const fingerprintOf = (plan: unknown) => createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0, 32);
export const fixLine = (f: Fix) => `Row ${f.line}, ${f.about}: ${f.problem}`;

// ---------------------------------------------------------------- Names we don't know

const distance = (a: string, b: string) => {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let corner = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(above + 1, row[j - 1] + 1, corner + (a[i - 1] === b[j - 1] ? 0 : 1));
      corner = above;
    }
  }
  return row[b.length];
};

/** "Engg" → Engineering, "Finanace" → Finance. Only a suggestion: the person confirms it. */
function closest(written: string, options: { value: string; label: string }[]) {
  const w = same(written);
  if (w.length < 2) return "";
  const starts = options.filter((o) => { return w.length >= 3 && same(o.label).startsWith(w.slice(0, 3)); });
  if (starts.length === 1) return starts[0].value;
  const near = options.map((o) => ({ o, d: distance(w, same(o.label)) })).sort((a, b) => a.d - b.d)[0];
  return near && near.d <= Math.max(1, Math.floor(w.length / 4)) ? near.o.value : "";
}

/**
 * Turns names in the file into ids: by exact name or id, then an answer given now, then one remembered from
 * an earlier upload. Anything else becomes a question, asked once for all its rows.
 */
export async function matcher(c: OrgTx, kind: MatchKind, options: { value: string; label: string }[], answers: Options["answers"], canAdd: boolean) {
  const known = new Map<string, string>();
  for (const o of options) known.set(same(o.value), o.value);
  for (const o of options) known.set(same(o.label), o.value);
  const ids = new Set(options.map((o) => o.value));
  const saved = new Map((await c.savedMatch.findMany({ where: { kind } })).filter((m) => ids.has(m.targetId) || m.targetId === "skip").map((m) => [m.text, m.targetId]));
  const questions = new Map<string, Question>();
  return {
    questions,
    /** An id, "new:<name>", "skip", or null when it's still a question. */
    find(written: string): string | null {
      const text = same(written);
      const hit = known.get(text);
      if (hit && text) return hit;
      const key = `${kind}:${text}`;
      const given = answers[key];
      const valid = given && (ids.has(given) || (given === "new" && canAdd && text) || (given === "skip" && kind === "APP")) ? given : "";
      if (!given && saved.has(text)) return saved.get(text)!;
      const q = questions.get(key);
      if (q) q.rows++;
      else {
        const extra = [
          ...(canAdd && text ? [{ value: "new", label: `Add "${written}" as new` }] : []),
          ...(kind === "APP" ? [{ value: "skip", label: "Leave it out" }] : []),
        ];
        questions.set(key, { key, kind, written, rows: 1, answer: valid || closest(written, options), open: !valid, options: [...options, ...extra] });
      }
      return !valid ? null : valid === "new" ? `new:${written}` : valid;
    },
  };
}

/** Remembers the answers for next time. */
export async function saveAnswers(tx: OrgTx, questions: Question[], answers: Options["answers"], ids: Map<string, string>) {
  for (const q of questions) {
    const text = q.key.slice(q.kind.length + 1);
    const answer = answers[q.key];
    const targetId = answer === "new" ? ids.get(`${q.kind}:${same(q.written)}`) : answer;
    if (!text || !targetId) continue;
    await tx.savedMatch.deleteMany({ where: { kind: q.kind, text } });
    await tx.savedMatch.create({ data: { kind: q.kind, text, targetId } });
  }
}

// ---------------------------------------------------------------- Finding a person

export type Someone = { id: string; name: string; email: string; number: string | null; active: boolean; startsOn?: Date | null };

/** Looks someone up by email or employee number. By name only if asked to, and only when one person has it. */
export function finder<P extends Someone>(people: P[], byName: boolean) {
  const byEmail = new Map(people.map((p) => [p.email, p]));
  const byNumber = new Map(people.filter((p) => p.number).map((p) => [same(p.number!), p]));
  const names = new Map<string, P[]>();
  for (const p of people) if (p.active) names.set(same(p.name), [...(names.get(same(p.name)) ?? []), p]);
  let fits = 0;
  return {
    get fits() { return fits; },
    /** A person, or why there's none. */
    find(written: string): P | string {
      const email = /<([^>]+)>/.exec(written)?.[1] ?? written; // "Asha Rao <asha@company.com>"
      const text = email.trim().toLowerCase();
      const hit = byEmail.get(text) ?? byNumber.get(same(written));
      if (hit) return hit.active ? hit : hit.startsOn ? `${hit.name} hasn't started yet.` : `${hit.name} has left the company.`;
      if (EMAIL.test(text)) return `Nobody has the email ${text}.`;
      const named = names.get(same(written)) ?? [];
      if (named.length === 1) {
        fits++;
        if (byName) return named[0];
        return `"${written}" is a name. Use an email or employee number.`;
      }
      return named.length ? `${named.length} people are called "${written}". Use an email or employee number.` : `Nobody has the email, employee number or name "${written}".`;
    },
  };
}

// ---------------------------------------------------------------- Dates

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SLASHED = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4}|\d{2})(?!\d)/;

/** Is 03/04/2026 the third of April or the fourth of March? The other dates in the column usually tell. */
export function dateOrder(values: string[]): "DMY" | "MDY" | "UNCLEAR" | "NONE" {
  let some = false, dmy = false, mdy = false;
  for (const v of values) {
    const m = SLASHED.exec(v);
    if (!m) continue;
    some = true;
    if (Number(m[1]) > 12) dmy = true;
    if (Number(m[2]) > 12) mdy = true;
  }
  return !some ? "NONE" : dmy === mdy ? "UNCLEAR" : dmy ? "DMY" : "MDY";
}

/** A day (midnight UTC), or null if the text isn't a real date. */
export function parseDay(text: string, order: "DMY" | "MDY"): Date | null {
  const make = (y: number, m: number, d: number) => {
    const year = y < 100 ? 2000 + y : y;
    const date = new Date(Date.UTC(year, m - 1, d));
    return date.getUTCMonth() === m - 1 && date.getUTCDate() === d && year >= 1990 && year <= 2100 ? date : null;
  };
  const t = text.trim();
  // Excel keeps a date as the number of days since 30 December 1899.
  if (/^\d{5}(\.\d+)?$/.test(t)) { const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(t)) * 864e5); return make(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); }
  const iso = /^(\d{4})[/.\-](\d{1,2})[/.\-](\d{1,2})(?!\d)/.exec(t);
  if (iso) return make(+iso[1], +iso[2], +iso[3]);
  const s = SLASHED.exec(t);
  if (s) return order === "DMY" ? make(+s[3], +s[2], +s[1]) : make(+s[3], +s[1], +s[2]);
  const month = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  const a = /^(\d{1,2})[\s\-]+([a-z]{3,9})[\s\-,]+(\d{2}|\d{4})$/i.exec(t); // 12 Jan 2026
  if (a) return month(a[2]) ? make(+a[3], month(a[2]), +a[1]) : null;
  const b = /^([a-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/i.exec(t); // Jan 12, 2026
  return b && month(b[1]) ? make(+b[3], month(b[1]), +b[2]) : null;
}

/** SQLite takes a limited number of values in one statement. */
export const inParts = <T,>(rows: T[], size = 400) => Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));

/** The plan itself, with everyone's details, stays on the server. */
export const publicPart = ({ problems, counts, questions, names, askDates, lists, ready, fingerprint }: Preview): Preview => ({ problems, counts, questions, names, askDates, lists, ready, fingerprint });
