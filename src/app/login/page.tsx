import { Suspense } from "react";
import Link from "next/link";
import { io } from "next/cache";
import { SignInIcon } from "@phosphor-icons/react/dist/ssr";
import { Avatar, Button, Card, CardBody, CardHead, CardSub, CardText, CardTitle } from "@/components";
import { allCompaniesDb } from "@/lib/db";
import { signInAs } from "@/lib/auth/actions";
import { DEMO_USERS } from "@/lib/auth/demo-users";
import { demoSignInOn, signUpOpen } from "@/lib/auth/mode";
import { AuthPage, Problem, WaysIn } from "../auth-parts";
import { RoleBadge, TEXT_LINK, initials } from "../(app)/people";

type Props = { searchParams: Promise<{ error?: string }> };

export default function LoginPage({ searchParams }: Props) {
  return (
    <>
      <AuthPage title="Sign in" lead="Type your work email and we'll send you a code. There's no password to remember.">
        <Suspense fallback={<p className="text-small text-ink-3">Loading…</p>}>
          <SignIn searchParams={searchParams} />
        </Suspense>
      </AuthPage>
      <Suspense>
        <DemoPeople />
      </Suspense>
    </>
  );
}

async function SignIn({ searchParams }: Props) {
  await io(); // settings are read when someone visits, not saved into the page by the build
  const { error } = await searchParams;
  return (
    <>
      <Problem error={error} />
      <WaysIn intent={{ kind: "login" }} />
      <p className="m-0 text-small text-ink-2">
        {signUpOpen() && <>New here? <Link className={TEXT_LINK} href="/signup">Create your company</Link>. </>}
        Your company already uses this? Just sign in with your work email.
      </p>
    </>
  );
}

/** Development only: walk through the app as any of the demo people. */
async function DemoPeople() {
  await io();
  if (!demoSignInOn()) return null;
  const people = await allCompaniesDb.employee.findMany({
    where: { active: true, OR: DEMO_USERS.map(({ orgId, email }) => ({ orgId, email })) },
    include: { department: true, org: true },
  });
  const companies = [...new Map(people.map((p) => [p.orgId, p.org])).values()].sort((a, b) => a.name.localeCompare(b.name));
  if (!companies.length) return null;

  return (
    <section className="mx-auto flex w-full max-w-3xl flex-col gap-6 border-t border-line px-6 py-10">
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-h2 font-heading">Demo people</h2>
        <p className="m-0 text-ink-2">Two made-up companies to explore. This part doesn&apos;t exist in the live app.</p>
      </div>
      {companies.map((company) => (
        <div key={company.id} className="flex flex-col gap-3">
          <h3 className="m-0 font-heading">{company.name}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {DEMO_USERS.filter((d) => d.orgId === company.id).map((demo) => {
              const p = people.find((x) => x.orgId === demo.orgId && x.email === demo.email);
              return p && (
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
                      <Button type="submit" variant="secondary" icon={<SignInIcon />}>Sign in as {p.name.split(" ")[0]}</Button>
                    </form>
                  </CardBody>
                </Card>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}
