/** The people you can sign in as on the demo login page, by company, and what each one shows off. */
export const DEMO_USERS = [
  { orgId: "acme", email: "priya.sharma@acme.test", shows: "Employee. Asks for Figma (needs her manager's approval); not allowed AWS Production." },
  { orgId: "acme", email: "arjun.mehta@acme.test", shows: "Employee. Laptop is out of warranty; AWS Production needs manager + IT approval." },
  { orgId: "acme", email: "rahul.verma@acme.test", shows: "Manager. Approves his Sales team's requests; has 3 waiting." },
  { orgId: "acme", email: "kavya.nair@acme.test", shows: "Manager. Arjun's team lead; approves Engineering requests." },
  { orgId: "acme", email: "meera.iyer@acme.test", shows: "IT admin. Sees the audit log and gives the final OK on high-risk access." },
  { orgId: "globex", email: "priya.sharma@globex.test", shows: "Employee. Same name as Priya at Acme, but a different person with different apps, tickets and articles." },
  { orgId: "globex", email: "elena.rossi@globex.test", shows: "Manager. Approves her own Sales team's requests, never Acme's." },
  { orgId: "globex", email: "nora.olsen@globex.test", shows: "IT admin. Sees Globex's people, tickets and audit log, and nothing of Acme's." },
] as const;

/** Company and email together: another company could add someone with the same email. */
export const isDemoUser = (e: { orgId: string; email: string }) => DEMO_USERS.some((d) => d.orgId === e.orgId && d.email === e.email);
