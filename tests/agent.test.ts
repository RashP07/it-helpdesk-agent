// The agent loop with a fake model: no API calls, no cost, same result every run.
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ChatCompletion } from "openai/resources/chat/completions";

// Each test queues the model's replies here, in order.
const queue: ChatCompletion["choices"][number]["message"][] = [];
const sentTools: string[][] = [];

vi.mock("@/lib/llm", async (orig) => ({
  ...(await orig<typeof import("@/lib/llm")>()),
  complete: vi.fn(async (params: { tools?: { function: { name: string } }[] }) => {
    sentTools.push((params.tools ?? []).map((t) => t.function.name));
    const message = queue.shift();
    if (!message) throw new Error("fake model: nothing queued");
    return {
      response: { choices: [{ index: 0, finish_reason: "stop", logprobs: null, message }] } as unknown as ChatCompletion,
      usage: { promptTokens: 10, completionTokens: 5, costUsd: 0.0001 },
    };
  }),
}));

const { claimsMissingTicket, runAgent } = await import("@/lib/agent/agent");
const { loadUser } = await import("@/lib/auth/load-user");
const { ACME, db } = await import("./acme");
type CurrentUser = NonNullable<Awaited<ReturnType<typeof loadUser>>>;

const say = (content: string) => ({ role: "assistant" as const, content, refusal: null });
const callTool = (name: string, args: unknown, id = "call_1") => ({
  role: "assistant" as const,
  content: null,
  refusal: null,
  tool_calls: [{ id, type: "function" as const, function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } }],
});

let priya: CurrentUser;
let rahul: CurrentUser;
beforeAll(async () => {
  priya = (await loadUser({ orgId: ACME, email: "priya.sharma@acme.test" }))!;
  rahul = (await loadUser({ orgId: ACME, email: "rahul.verma@acme.test" }))!;
});

describe("agent loop", () => {
  it("answers directly when no tool is needed", async () => {
    queue.push(say("Hello Priya!"));
    const r = await runAgent(priya, [{ role: "user", content: "hi" }]);
    expect(r.reply).toBe("Hello Priya!");
    expect(r.steps).toHaveLength(0);
  });

  it("runs a tool through the gate, then replies", async () => {
    queue.push(callTool("request_access", { app: "Figma", reason: "Pitch deck" }), say("Sent to Rahul."));
    const r = await runAgent(priya, [{ role: "user", content: "I need Figma for a pitch deck" }]);
    expect(r.steps[0]).toMatchObject({ tool: "request_access", result: { outcome: "PENDING_APPROVAL" } });
    expect(r.usage.calls).toBe(2);
    const log = await db.auditLog.findFirst({ where: { actorId: priya.id, action: "request_access" }, orderBy: { createdAt: "desc" } });
    expect(log?.outcome).toBe("PENDING_APPROVAL");
  });

  it("the gate still blocks a tool the model wasn't offered", async () => {
    queue.push(callTool("list_pending_approvals", {}), say("Sorry."));
    const r = await runAgent(priya, [{ role: "user", content: "show approvals" }]);
    expect(r.steps[0].result.outcome).toBe("DENIED_BY_POLICY");
  });

  it("offers each role only its own tools", async () => {
    sentTools.length = 0;
    queue.push(say("ok"), say("ok"));
    await runAgent(priya, [{ role: "user", content: "x" }]);
    await runAgent(rahul, [{ role: "user", content: "x" }]);
    expect(sentTools[0]).not.toContain("list_pending_approvals");
    expect(sentTools[1]).toContain("list_pending_approvals");
  });

  it("survives broken JSON from the model without running anything", async () => {
    queue.push(callTool("create_ticket", "{not json"), say("Let me try again."));
    const before = await db.ticket.count();
    const r = await runAgent(priya, [{ role: "user", content: "open a ticket" }]);
    expect(r.steps[0].result.outcome).toBe("ERROR");
    expect(await db.ticket.count()).toBe(before);
    // The refused call is still in the audit log.
    const audit = await db.auditLog.findFirst({ where: { actorId: priya.id, action: "create_ticket" }, orderBy: { createdAt: "desc" } });
    expect(audit).toMatchObject({ outcome: "ERROR", input: "{not json" });
  });

  it("stops after too many steps", async () => {
    for (let i = 0; i < 6; i++) queue.push(callTool("get_my_profile", {}, `call_${i}`));
    const r = await runAgent(priya, [{ role: "user", content: "loop" }]);
    expect(r.steps).toHaveLength(6);
    expect(r.reply).toMatch(/too many steps/);
  });
});

describe("a reply that says a ticket was opened when none was", () => {
  const ask = [{ role: "user" as const, content: "My laptop is slow, open a ticket" }];
  const lie = "I checked your device and the help article, and opened a hardware ticket for you.";
  const ticket = { type: "PROBLEM", title: "Slow laptop", description: "Very slow", category: "HARDWARE" };

  it("isn't sent: the model is told, and opens the ticket", async () => {
    queue.push(say(lie), callTool("create_ticket", ticket), say("Your ticket is open."));
    const r = await runAgent(priya, ask);
    expect(r.reply).toBe("Your ticket is open.");
    expect(r.steps[0]).toMatchObject({ tool: "create_ticket", result: { outcome: "SUCCESS" } });
  });

  it("gets a correction from code if the model insists", async () => {
    queue.push(say(lie), say(lie));
    expect((await runAgent(priya, ask)).reply).toMatch(/Correction: no ticket has been opened yet/);
  });

  it("leaves honest replies alone", () => {
    for (const ok of [
      "Shall I go ahead and open a ticket?", "I haven't opened a ticket yet.", "Once I've opened the ticket, IT will reply.",
      "I can open a ticket if you like.", "No ticket was opened.", "If you want, a ticket can be opened for you.",
    ]) expect(claimsMissingTicket(ok, []), ok).toBe(false);
    for (const bad of [lie, "I've opened a ticket for the IT team.", "I have raised an urgent ticket."]) expect(claimsMissingTicket(bad, []), bad).toBe(true);
    // A ticket opened earlier in the chat is a fact, not a false claim.
    expect(claimsMissingTicket("I opened a ticket for that.", [], [{ role: "assistant", content: "Ticket #1022 is open." }])).toBe(false);
  });
});
