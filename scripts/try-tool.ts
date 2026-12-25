// Call one agent tool as one employee, through the same gate the agent will use.
// Usage:
//   pnpm tool <email> <tool> ['<json input>']
//   pnpm tool priya.sharma@acme.test request_access '{"app":"Figma","reason":"Client pitch deck"}'
//   pnpm tool priya.sharma@acme.test list            (lists the tools this person may use)

import { config } from "dotenv";
config({ path: ".env" });

async function main() {
  const { loadUser } = await import("@/lib/auth/load-user");
  const { DEMO_USERS } = await import("@/lib/auth/demo-users");
  // Two companies can hold the same email; for the demo people we know which company is meant.
  const whoIs = (email: string) => ({ orgId: DEMO_USERS.find((d) => d.email === email)?.orgId ?? "acme", email });
  const { runTool } = await import("@/lib/agent/run-tool");
  const { toolDefinitionsFor } = await import("@/lib/agent/tools");

  const [email, tool, json] = process.argv.slice(2);
  if (!email || !tool) {
    console.log("Usage: pnpm tool <email> <tool> ['<json input>']");
    process.exit(1);
  }
  const user = await loadUser(whoIs(email));
  if (!user) throw new Error(`No active employee with email ${email}`);
  console.log(`As ${user.name} (${user.role}, ${user.department.name})\n`);

  if (tool === "list") {
    for (const t of toolDefinitionsFor(user.role)) console.log(`- ${t.function.name}: ${t.function.description}`);
    return;
  }

  const result = await runTool(tool, json ? JSON.parse(json) : {}, { user });
  console.log(`${result.outcome}: ${result.message}`);
  if (result.data !== undefined) console.log(JSON.stringify(result.data, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
