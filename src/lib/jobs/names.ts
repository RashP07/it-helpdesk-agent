/** The work the app does by itself. What each one does is in runner.ts. */
export const JOBS = {
  DATES: { label: "First and last days", everyMinutes: 5 },
  REMINDERS: { label: "Reminders about waiting requests", everyMinutes: 30 },
  TICKET_TIMES: { label: "Time limits on tickets", everyMinutes: 5 },
  INVITES: { label: "Reminders about unused invites", everyMinutes: 60 },
  AUDIT: { label: "Check that audit records weren't changed", everyMinutes: 1440 },
  EMAIL: { label: "Emails", everyMinutes: 1 },
} as const;
export type JobName = keyof typeof JOBS;
