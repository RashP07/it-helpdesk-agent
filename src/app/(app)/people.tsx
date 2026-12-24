import { Badge } from "@/components";

const ROLE_LABEL: Record<string, string> = { EMPLOYEE: "Employee", MANAGER: "Manager", IT_ADMIN: "IT admin" };
const ROLE_TONE = { EMPLOYEE: "neutral", MANAGER: "info", IT_ADMIN: "warning" } as const;

export function RoleBadge({ role }: { role: string }) {
  return <Badge tone={ROLE_TONE[role as keyof typeof ROLE_TONE] ?? "neutral"}>{ROLE_LABEL[role] ?? role}</Badge>;
}

export function initials(name: string) {
  return name.split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase();
}

export const LOCATION_LABEL: Record<string, string> = { BANGALORE: "Bangalore", LONDON: "London", NEW_YORK: "New York" };

/** Text link style for server pages (Caret's linkClass lives in a client module). */
export const TEXT_LINK = "text-ink underline decoration-line-strong underline-offset-2 hover:decoration-ink";
