/** The people you can sign in as on the demo login page, and what each one shows off. */
export const DEMO_USERS = [
  { email: "priya.sharma@acme.test", shows: "Employee. Asks for Figma (needs her manager's approval); not allowed AWS Production." },
  { email: "arjun.mehta@acme.test", shows: "Employee. Laptop is out of warranty; AWS Production needs manager + IT approval." },
  { email: "rahul.verma@acme.test", shows: "Manager. Approves his Sales team's requests; has 3 waiting." },
  { email: "kavya.nair@acme.test", shows: "Manager. Arjun's team lead; approves Engineering requests." },
  { email: "meera.iyer@acme.test", shows: "IT admin. Sees the audit log and gives the final OK on high-risk access." },
] as const;

export const DEMO_EMAILS: readonly string[] = DEMO_USERS.map((d) => d.email);
