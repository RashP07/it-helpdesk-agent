// Calendar days. A day is stored as midnight UTC, whatever the time zone. Which day it is *now* depends on
// where the company is: the last day of someone in California isn't over when it's over in London.

import type { OrgTx } from "@/lib/db";

export const DAY_MS = 864e5;
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (d: Date, n: number) => new Date(+d + n * DAY_MS);
/** "5 Jan 2027" */
export const sayDay = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "2027-01-05" → that day, or null if it isn't a real one. */
export function readDay(text: string) {
  const d = new Date(`${text}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(+d) && isoDay(d) === text ? d : null;
}

export function isTimeZone(zone: string) {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The day and the hour it is right now in a time zone. */
export function localTime(zone: string, now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  return { today: new Date(`${parts.year}-${parts.month}-${parts.day}T00:00:00Z`), hour: Number(parts.hour) };
}

export const zoneOf = async (c: OrgTx) => (await c.companySetup.findFirst({ select: { timeZone: true } }))?.timeZone ?? "UTC";
/** Which day it is now at this company. */
export const todayFor = async (c: OrgTx, now = new Date()) => localTime(await zoneOf(c), now).today;

/** Saturday and Sunday don't count as waiting. */
export const isWeekend = (day: Date) => day.getUTCDay() === 0 || day.getUTCDay() === 6;
/** How many working days have started after `from`, up to and including `to`. Friday to Monday is 1. */
export function workingDaysBetween(from: Date, to: Date) {
  let n = 0;
  for (let d = addDays(from, 1); d <= to && n < 1000; d = addDays(d, 1)) if (!isWeekend(d)) n++;
  return n;
}
