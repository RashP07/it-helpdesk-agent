import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import OpenAI from "openai";
import { ACME, db } from "./acme";
import { loadUser } from "@/lib/auth/load-user";
import { checkChatLimit, totalLimit } from "@/lib/rate-limit";
import { classify, failureMessage, LlmError } from "@/lib/llm";
import { complexReason, pickModel } from "@/lib/agent/route-model";
import type { ToolStep } from "@/lib/agent/agent";

// Stage 12: rate limits, outage handling and model routing. No real model calls.

const llm = vi.hoisted(() => ({ complete: vi.fn() }));
vi.mock("@/lib/llm", async (orig) => ({ ...(await orig<typeof import("@/lib/llm")>()), complete: llm.complete }));

afterEach(() => {
  delete process.env.RATE_LIMIT_PER_HOUR;
  delete process.env.RATE_LIMIT_TOTAL_PER_HOUR;
  delete process.env.LLM_MODEL_STRONG;
  llm.complete.mockReset();
});

async function personWithMessages(times: Date[]) {
  const id = randomUUID();
  await db.employee.create({ data: { id, email: `${id}@acme.test`, name: "Test", title: "Dev", role: "EMPLOYEE", location: "BANGALORE", departmentId: "ENG" } });
  const convo = await db.conversation.create({ data: { employeeId: id } });
  for (const createdAt of times) await db.message.create({ data: { conversationId: convo.id, role: "user", content: "hi", createdAt } });
  // Replies don't count towards the limit.
  await db.message.create({ data: { conversationId: convo.id, role: "assistant", content: "hello" } });
  return id;
}
const ago = (min: number) => new Date(Date.now() - min * 60_000);

describe("rate limit", () => {
  it("counts only this person's own messages from the last hour", async () => {
    process.env.RATE_LIMIT_PER_HOUR = "3";
    const id = await personWithMessages([ago(90), ago(70), ago(10)]); // two are older than an hour
    const r = await checkChatLimit((await loadUser({ id }))!);
    expect(r).toEqual({ ok: true, remaining: 1 });
  });

  it("refuses at the limit and says when they can send again", async () => {
    process.env.RATE_LIMIT_PER_HOUR = "3";
    const id = await personWithMessages([ago(50), ago(20), ago(5)]);
    const r = await checkChatLimit((await loadUser({ id }))!);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    // The oldest (50 min ago) frees up in about 10 minutes.
    expect(r.retryAfterSeconds).toBeGreaterThan(9 * 60);
    expect(r.retryAfterSeconds).toBeLessThanOrEqual(10 * 60);
    expect(r.message).toMatch(/3 messages in the last hour.*about 10 minutes/);
  });

  it("also caps everyone together", async () => {
    const id = await personWithMessages([]);
    const all = await db.message.count({ where: { role: "user", button: false, createdAt: { gte: ago(60) } } });
    process.env.RATE_LIMIT_TOTAL_PER_HOUR = String(Math.max(1, all));
    // Connected accounts raise the limit, and other test files may have left some.
    const more = Math.max(1, totalLimit(await db.account.count()) - all);
    await personWithMessages(Array.from({ length: more }, () => ago(1)));
    const r = await checkChatLimit((await loadUser({ id }))!);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/a lot of messages right now/);
  });

  it("ignores a broken setting and uses the default of 20", async () => {
    process.env.RATE_LIMIT_PER_HOUR = "lots";
    const id = await personWithMessages(Array.from({ length: 19 }, (_, i) => ago(i + 1)));
    expect(await checkChatLimit((await loadUser({ id }))!)).toEqual({ ok: true, remaining: 0 });
  });
});

describe("AI outages", () => {
  it("sorts provider errors into kinds with plain messages", () => {
    expect(classify(new OpenAI.APIConnectionTimeoutError()).kind).toBe("timeout");
    expect(classify(new OpenAI.APIConnectionError({ message: "x" })).kind).toBe("unreachable");
    expect(classify(OpenAI.APIError.generate(429, undefined, "slow down", new Headers())).kind).toBe("busy");
    expect(classify(OpenAI.APIError.generate(402, undefined, "no credits", new Headers())).kind).toBe("credits");
    expect(classify(OpenAI.APIError.generate(401, undefined, "bad key", new Headers())).kind).toBe("config");
    expect(classify(OpenAI.APIError.generate(503, undefined, "down", new Headers())).kind).toBe("down");
    expect(classify(new Error("LLM_MODEL is not set in .env.")).kind).toBe("config");
    expect(failureMessage("config")).not.toMatch(/key|401|LLM_/i);
  });

  it("if the AI fails after a tool ran, the reply says what was already done", async () => {
    const { runAgent } = await import("@/lib/agent/agent");
    const priya = (await loadUser({ orgId: ACME, email: "priya.sharma@acme.test" }))!;
    llm.complete
      .mockResolvedValueOnce({
        response: { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "get_my_profile", arguments: "{}" } }] } }] },
        usage: { promptTokens: 1, completionTokens: 1, costUsd: 0 },
      })
      .mockRejectedValueOnce(new LlmError("timeout"));
    const r = await runAgent(priya, [{ role: "user", content: "who am I?" }]);
    expect(r.steps.map((s) => s.tool)).toEqual(["get_my_profile"]);
    expect(r.reply).toMatch(/took too long[\s\S]*couldn't finish[\s\S]*Here's what I did/);
  });

  it("if the AI fails before anything ran, the error goes to the caller", async () => {
    const { runAgent } = await import("@/lib/agent/agent");
    const priya = (await loadUser({ orgId: ACME, email: "priya.sharma@acme.test" }))!;
    llm.complete.mockRejectedValueOnce(new LlmError("busy"));
    await expect(runAgent(priya, [{ role: "user", content: "hi" }])).rejects.toMatchObject({ kind: "busy" });
  });
});

describe("model routing", () => {
  const step = (outcome: string): ToolStep => ({ tool: "x", input: {}, result: { outcome, message: "" } as ToolStep["result"] });
  const ask = (content: string) => [{ role: "user" as const, content }];

  it("simple questions stay on the cheap model", () => {
    expect(complexReason(ask("How do I set up the VPN?"))).toBeNull();
  });
  it("long, multi-part, long-running or struggling turns are complex", () => {
    expect(complexReason(ask("x".repeat(401)))).toBe("long message");
    expect(complexReason(ask("I need Figma, and also my laptop is slow"))).toBe("several requests");
    expect(complexReason(Array.from({ length: 6 }, () => ({ role: "user" as const, content: "ok" })))).toBe("long conversation");
    expect(complexReason(ask("hi"), [step("ERROR")])).toBe("a tool call failed");
    expect(complexReason(ask("hi"), [step("SUCCESS"), step("SUCCESS"), step("SUCCESS")])).toBe("many steps");
  });
  it("uses the strong model only when one is set", () => {
    const hard = ask("x".repeat(500));
    expect(pickModel(hard).model).toBe(process.env.LLM_MODEL);
    process.env.LLM_MODEL_STRONG = "some/strong-model";
    expect(pickModel(hard)).toMatchObject({ model: "some/strong-model", tier: "complex" });
    expect(pickModel(ask("hi")).model).toBe(process.env.LLM_MODEL);
  });
});
