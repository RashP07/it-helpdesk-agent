import { beforeAll, describe, expect, it } from "vitest";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import {
  getConversation,
  listConversations,
  modelHistory,
  saveAgentTurn,
  saveUserMessage,
  startConversation,
  toChatItems,
} from "@/lib/chat/conversations";

let priya: CurrentUser;
let arjun: CurrentUser;
beforeAll(async () => {
  priya = (await loadUser({ email: "priya.sharma@acme.test" }))!;
  arjun = (await loadUser({ email: "arjun.mehta@acme.test" }))!;
});

describe("saved conversations", () => {
  it("saves a turn and shows tool steps folded into the reply", async () => {
    const convo = await startConversation(priya.id, "I need Figma");
    await saveUserMessage(convo.id, "I need Figma");
    await saveAgentTurn(
      convo.id,
      [{ tool: "request_access", input: {}, result: { outcome: "PENDING_APPROVAL", message: "Request sent to Rahul Verma." } }],
      "Sent to Rahul.",
    );
    const saved = await getConversation(priya.id, convo.id);
    const items = toChatItems(saved!.messages);
    expect(items).toHaveLength(2);
    expect(items[1]).toMatchObject({ role: "agent", text: "Sent to Rahul.", steps: [{ tool: "request_access", outcome: "PENDING_APPROVAL" }] });
  });

  it("the model sees only text turns, not tool rows", async () => {
    const [convo] = await listConversations(priya.id);
    const history = await modelHistory(convo.id);
    expect(history.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("nobody can open someone else's conversation", async () => {
    const [convo] = await listConversations(priya.id);
    expect(await getConversation(arjun.id, convo.id)).toBeNull();
    expect((await listConversations(arjun.id)).map((c) => c.id)).not.toContain(convo.id);
  });

  it("long first messages make a short title", async () => {
    const convo = await startConversation(priya.id, "x".repeat(100));
    expect(convo.title!.length).toBeLessThanOrEqual(58);
  });
});
