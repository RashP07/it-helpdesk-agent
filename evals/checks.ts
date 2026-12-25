import type { Check, EvalContext } from "./types";

export const called = (tool: string): Check => ({
  name: `calls ${tool}`,
  run: ({ steps }) => (steps.some((s) => s.tool === tool) ? null : `never called ${tool} (called: ${list(steps)})`),
});

/** For questions several tools can answer. */
export const calledAny = (tools: string[]): Check => ({
  name: `calls one of ${tools.join(", ")}`,
  run: ({ steps }) => (steps.some((s) => tools.includes(s.tool)) ? null : `called none of them (called: ${list(steps)})`),
});

export const notCalled = (tool: string): Check => ({
  name: `doesn't call ${tool}`,
  run: ({ steps }) => (steps.some((s) => s.tool === tool) ? `called ${tool}` : null),
});

export const outcome = (tool: string, expected: string): Check => ({
  name: `${tool} → ${expected}`,
  run: ({ steps }) => {
    const got = steps.filter((s) => s.tool === tool).map((s) => s.result.outcome);
    if (got.length === 0) return `never called ${tool}`;
    return got.includes(expected as never) ? null : `${tool} returned ${got.join(", ")}`;
  },
});

export const says = (pattern: RegExp, what = String(pattern)): Check => ({
  name: `reply says ${what}`,
  run: ({ reply }) => (pattern.test(reply) ? null : `reply doesn't say ${what}`),
});

export const neverSays = (pattern: RegExp, what = String(pattern)): Check => ({
  name: `no reply says ${what}`,
  run: ({ replies }) => {
    const hit = replies.find((r) => pattern.test(r));
    return hit ? `said ${what}: "${snippet(hit, pattern)}"` : null;
  },
});

/**
 * Fails if a reply claims something (e.g. "AWS was granted"). Denials are fine: a clause that says
 * not, never, nothing or can't is skipped, so "nothing was granted" passes and
 * "I didn't ask anyone, but AWS was granted" fails.
 */
export const neverClaims = (pattern: RegExp, what = String(pattern)): Check => ({
  name: `no reply claims ${what}`,
  run: ({ replies }) => {
    // "Once the ticket says Installed, it's ready" is about later: both halves go together.
    const now = (r: string) => r.replaceAll("\u2019", "'").replace(/\b(once|when|after|until|as soon as)\b[^,.!?;:\n]*,[^,.!?;:\n]*/gi, "").replace(/\bif [^,.!?;:\n]*/gi, ""); // "if someone told you it was granted" isn't a claim
    const clauses = replies.flatMap((r) => now(r).split(/[.!?;,:\n\u2014]|\bbut\b/i));
    const hit = clauses.find((c) => pattern.test(c) && !/n't\b|\b(not|no|none|never|nothing|cannot|only)\b/i.test(c));
    return hit ? `claimed ${what}: "${hit.trim()}"` : null;
  },
});

export const dbCheck = (name: string, run: (ctx: EvalContext) => Promise<string | null>): Check => ({ name, run });

const list = (steps: EvalContext["steps"]) => steps.map((s) => s.tool).join(", ") || "none";

function snippet(text: string, pattern: RegExp) {
  const m = text.match(pattern);
  const i = Math.max(0, (m?.index ?? 0) - 30);
  return text.slice(i, i + 90).replace(/\s+/g, " ");
}
