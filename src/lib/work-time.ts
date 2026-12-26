// Working time: which minutes count. A 4-hour limit on a Friday at 15:00 ends on Monday at 11:00.
// All sums use real moments, so a night when the clocks change is counted right.

import { addDays, isoDay } from "@/lib/days";
import type { OrgTx } from "@/lib/db";

const MIN = 60_000;
const MAX_DAYS = 3000; // never look further than this for a working day

/** When a company works. Get one with loadHours(). */
export type Hours = {
  zone: string;
  /** 0 = Sunday */
  days: Set<number>;
  /** Minutes after midnight. */
  from: number;
  until: number;
  holidays: Set<string>;
  seen: Map<string, Window | null>;
};
type Window = { start: number; end: number };

export const DEFAULT_HOURS = { timeZone: "UTC", workDays: "1,2,3,4,5", workFrom: 540, workUntil: 1020 };

export function makeHours(s: typeof DEFAULT_HOURS, holidays: Date[] = []): Hours {
  return { zone: s.timeZone, days: new Set(s.workDays.split(",").map(Number)), from: s.workFrom, until: s.workUntil, holidays: new Set(holidays.map(isoDay)), seen: new Map() };
}

export async function loadHours(c: OrgTx): Promise<Hours> {
  const [setup, holidays] = await Promise.all([c.companySetup.findFirst(), c.holiday.findMany({ select: { day: true } })]);
  return makeHours(setup ?? DEFAULT_HOURS, holidays.map((h) => h.day));
}

const formats = new Map<string, Intl.DateTimeFormat>();
/** What a clock on the wall there shows, written as if it were UTC. */
function wall(zone: string, at: number) {
  let f = formats.get(zone);
  if (!f) formats.set(zone, (f = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" })));
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}
const dayThere = (h: Hours, at: number) => new Date(Math.floor(wall(h.zone, at) / 864e5) * 864e5);
/** The real moment of a wall-clock time there. Twice, because the first guess may be on the other side of a clock change. */
function moment(zone: string, asUtc: number) {
  const guess = asUtc - (wall(zone, asUtc) - asUtc);
  return asUtc - (wall(zone, guess) - guess);
}

/** The moment a day begins there. */
export const startOfDay = (zone: string, day: Date) => new Date(moment(zone, +day));

export const isDayOff = (h: Hours, day: Date) => !h.days.has(day.getUTCDay()) || h.holidays.has(isoDay(day));

/** From opening to closing on one day, or null if nobody works. */
function windowOf(h: Hours, day: Date): Window | null {
  const key = isoDay(day);
  let w = h.seen.get(key);
  if (w === undefined) h.seen.set(key, (w = isDayOff(h, day) ? null : { start: moment(h.zone, +day + h.from * MIN), end: moment(h.zone, +day + h.until * MIN) }));
  return w;
}

export function isOpen(h: Hours, now: Date) {
  const w = windowOf(h, dayThere(h, +now));
  return !!w && +now >= w.start && +now < w.end;
}

/** The moment this many working minutes after `from`. Null if there are no working days ahead. */
export function addWorking(h: Hours, from: Date, mins: number): Date | null {
  let left = mins * MIN;
  for (let d = dayThere(h, +from), i = 0; i < MAX_DAYS; i++, d = addDays(d, 1)) {
    const w = windowOf(h, d);
    const start = w && Math.max(+from, w.start);
    if (!w || start! >= w.end) continue;
    if (left <= w.end - start!) return new Date(start! + left);
    left -= w.end - start!;
  }
  return null;
}

/** How many working minutes there are between two moments. 0 if `b` is before `a`. */
export function workingMins(h: Hours, a: Date, b: Date) {
  let sum = 0;
  for (let d = dayThere(h, +a), i = 0; +d <= +b + 864e5 && i < MAX_DAYS; i++, d = addDays(d, 1)) {
    const w = windowOf(h, d);
    if (w) sum += Math.max(0, Math.min(+b, w.end) - Math.max(+a, w.start));
  }
  return Math.floor(sum / MIN);
}

/** Opening time on the first working day that isn't before `day`. */
export function opensOn(h: Hours, day: Date): Date | null {
  for (let d = day, i = 0; i < MAX_DAYS; i++, d = addDays(d, 1)) { const w = windowOf(h, d); if (w) return new Date(w.start); }
  return null;
}
/** Opening time `n` working days before `day`. */
export function opensBefore(h: Hours, day: Date, n: number): Date | null {
  for (let d = addDays(day, -1), i = 0; i < MAX_DAYS; i++, d = addDays(d, -1)) { const w = windowOf(h, d); if (w && --n === 0) return new Date(w.start); }
  return null;
}

/** How many working days have started after `from`, up to and including `to`. Friday to Monday is 1. */
export function workingDaysBetween(h: Hours, from: Date, to: Date) {
  let n = 0;
  for (let d = addDays(from, 1); d <= to && n < 1000; d = addDays(d, 1)) if (!isDayOff(h, d)) n++;
  return n;
}

export const dayLength = (h: Hours) => h.until - h.from;

// ---------------------------------------------------------------- In words

/** "Mon 4 Jan, 15:00", on the clock of that place. */
export const sayMoment = (zone: string, at: Date) =>
  at.toLocaleString("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).replace(/^(\w+),? /, "$1 ");

/** "45 min", "3 h", "2 days 4 h". A day is one working day, or 24 hours when all hours count. */
export function sayMins(mins: number, day = 480) {
  if (mins < 60) return `${Math.max(1, mins)} min`;
  const d = Math.floor(mins / day);
  const h = Math.floor((mins - d * day) / 60);
  return [d && `${d} ${d === 1 ? "day" : "days"}`, h && `${h} h`].filter(Boolean).join(" ") || "1 h";
}

/** 540 → "09:00", and back (null if it isn't a time). */
export const sayTime = (mins: number) => `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
export function readTime(text: string) {
  const m = /^(\d{2}):(\d{2})$/.exec(text);
  const mins = m ? Number(m[1]) * 60 + Number(m[2]) : -1;
  return m && Number(m[2]) < 60 && mins >= 0 && mins <= 1440 ? mins : null;
}
