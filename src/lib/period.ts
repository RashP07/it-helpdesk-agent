// "Last 30 days" on every report: whole days on the company's own calendar, today included. One place, so
// two pages never disagree about the same period.

import { addDays, localTime } from "@/lib/days";
import { startOfDay } from "@/lib/work-time";

export const PERIODS = [7, 30, 90, 365] as const;
export type Period = (typeof PERIODS)[number];
export const readPeriod = (text: string | string[] | undefined): Period => PERIODS.find((d) => String(d) === text) ?? 30;
export const periodName = (days: Period) => (days === 365 ? "Last year" : `Last ${days} days`);

/** The first day of the period, and the moment it begins there. */
export function periodStart(zone: string, days: number, now: Date) {
  const day = addDays(localTime(zone, now).today, 1 - days);
  return { day, at: startOfDay(zone, day) };
}
