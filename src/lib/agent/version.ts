import { createHash } from "node:crypto";
import { ALL_ROLES } from "@/lib/permissions";
import { systemPrompt } from "./prompt";
import { toolDefinitionsFor } from "./tools";

let version: string | undefined;

/** Names the agent's instructions and tools as they are in this code. It changes by itself when either one changes. */
export function promptVersion() {
  const nobody = { name: "", title: "", role: "EMPLOYEE", org: { name: "" }, department: { name: "" }, manager: null } as unknown as Parameters<typeof systemPrompt>[0];
  return (version ??= createHash("sha256").update(systemPrompt(nobody, new Date(0)) + JSON.stringify(ALL_ROLES.map(toolDefinitionsFor))).digest("hex").slice(0, 8));
}
