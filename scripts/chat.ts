// Chat with the agent in the terminal, as one employee.
//   pnpm chat priya.sharma@acme.test                    (type messages; empty line or "exit" to stop)
//   pnpm chat priya.sharma@acme.test "msg 1" "msg 2"    (sends each message in turn, then exits)

import { config } from "dotenv";
config({ path: ".env", quiet: true });
import readline from "node:readline/promises";

const ESC = String.fromCharCode(27);
const dim = (s: string) => `${ESC}[2m${s}${ESC}[0m`;
const bold = (s: string) => `${ESC}[1m${s}${ESC}[0m`;

async function main() {
  const { loadUser } = await import("@/lib/auth/load-user");
  const { DEMO_USERS } = await import("@/lib/auth/demo-users");
  // Two companies can hold the same email; for the demo people we know which company is meant.
  const whoIs = (email: string) => ({ orgId: DEMO_USERS.find((d) => d.email === email)?.orgId ?? "acme", email });
  const { runAgent } = await import("@/lib/agent/agent");
  type ChatMessage = import("@/lib/agent/agent").ChatMessage;

  const [email, ...scripted] = process.argv.slice(2);
  if (!email) throw new Error('Usage: pnpm chat <email> ["message" ...]');
  const user = await loadUser(whoIs(email));
  if (!user) throw new Error(`No active employee with email ${email}`);
  console.log(dim(`Signed in as ${user.name} (${user.title}, ${user.department.name})\n`));

  const history: ChatMessage[] = [];
  let totalCost = 0;
  const rl = scripted.length ? null : readline.createInterface({ input: process.stdin, output: process.stdout });

  for (let i = 0; ; i++) {
    const text = rl ? (await rl.question(bold("You: "))).trim() : scripted[i];
    if (!text || text === "exit") break;
    if (!rl) console.log(`${bold("You:")} ${text}`);

    history.push({ role: "user", content: text });
    const started = Date.now();
    const { reply, steps, usage } = await runAgent(user, history);
    history.push({ role: "assistant", content: reply });
    totalCost += usage.costUsd;

    for (const s of steps) console.log(dim(`  -> ${s.tool}(${JSON.stringify(s.input)}) = ${s.result.outcome}`));
    console.log(`${bold("Agent:")} ${reply}`);
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    const tokens = usage.promptTokens + usage.completionTokens;
    console.log(dim(`  ${secs}s, ${usage.calls} model call(s), ${tokens} tokens, $${usage.costUsd.toFixed(5)}\n`));
  }
  rl?.close();
  console.log(dim(`Total cost: $${totalCost.toFixed(5)}`));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
