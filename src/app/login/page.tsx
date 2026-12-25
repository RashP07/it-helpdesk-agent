import { Suspense } from "react";
import { io } from "next/cache";
import { SignInIcon } from "@phosphor-icons/react/dist/ssr";
import { Avatar, Badge, Button, Callout, Card, CardBody, CardHead, CardSub, CardText, CardTitle } from "@/components";
import { allCompaniesDb } from "@/lib/db";
import { signInAs } from "@/lib/auth/actions";
import { DEMO_USERS } from "@/lib/auth/demo-users";
import { CompanyStats } from "../company-stats";
import { RoleBadge, initials } from "../(app)/people";

export default function LoginPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-12">
      <div className="flex flex-col gap-2">
        <Badge tone="live" dot className="self-start">Demo sign-in</Badge>
        <h1 className="text-h1 font-heading">IT Helpdesk Agent</h1>
        <p className="text-ink-2">Choose who to sign in as. Each person sees what their role allows, and only their own company.</p>
      </div>

      <Callout tone="info" title="No passwords in the demo">
        A real company would sign in with SSO (for example Microsoft Entra ID). The rest of the app only
        reads the session, so swapping this page for SSO changes nothing else.
      </Callout>

      <Suspense fallback={<Card empty><CardText>Loading people…</CardText></Card>}>
        <DemoUsers />
      </Suspense>

    </main>
  );
}

async function DemoUsers() {
  // Read the database when someone visits. Without this, the build saves the answer into the page for good.
  await io();
  const people = await allCompaniesDb.employee.findMany({
    where: { OR: DEMO_USERS.map(({ orgId, email }) => ({ orgId, email })) },
    include: { department: true, org: true },
  });
  const companies = [...new Map(people.map((p) => [p.orgId, p.org])).values()].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <>
      {companies.map((company) => (
        <section key={company.id} className="flex flex-col gap-3">
          <h2 className="font-heading">{company.name}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
      {DEMO_USERS.filter((d) => d.orgId === company.id).map((demo) => {
        const p = people.find((x) => x.orgId === demo.orgId && x.email === demo.email);
        if (!p) return null;
        return (
          <Card key={p.id}>
            <CardBody className="flex flex-col gap-3">
              <CardHead className="mb-0">
                <Avatar initials={initials(p.name)} round />
                <div className="flex min-w-0 flex-1 flex-col">
                  <CardTitle>{p.name}</CardTitle>
                  <CardSub>{p.title} · {p.department.name}</CardSub>
                </div>
                <RoleBadge role={p.role} />
              </CardHead>
              <CardText>{demo.shows}</CardText>
              <form action={signInAs}>
                <input type="hidden" name="employeeId" value={p.id} />
                <Button type="submit" variant="secondary" icon={<SignInIcon />}>
                  Sign in as {p.name.split(" ")[0]}
                </Button>
              </form>
            </CardBody>
          </Card>
        );
      })}
          </div>
          <CompanyStats orgId={company.id} />
        </section>
      ))}
    </>
  );
}
