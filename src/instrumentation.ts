// Runs once when the server starts. Starts the clock for the work the app does by itself (src/lib/jobs).

const EVERY_MS = 60_000;

export async function register() {
  // JOBS=off: this server doesn't do them. Something else has to, or first days, last days and reminders stop.
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.JOBS === "off" || process.env.NEXT_PHASE === "phase-production-build") return;
  const g = globalThis as { jobsClock?: ReturnType<typeof setInterval> };
  clearInterval(g.jobsClock); // in development this file can load again
  const run = async () => {
    try {
      await (await import("@/lib/jobs/runner")).tick();
    } catch (err) {
      console.error("[jobs]", err instanceof Error ? err.message : err);
    }
  };
  g.jobsClock = setInterval(run, EVERY_MS);
  setTimeout(run, 5000).unref();
}
