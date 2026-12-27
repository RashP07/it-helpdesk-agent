import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SignInIcon } from "@phosphor-icons/react/dist/ssr";
import { Button, Callout, Card, CardBody, CardSub, CardTitle, LinkButton } from "@/components";
import { EMAIL_ISSUER, companiesOf } from "@/lib/auth/accounts";
import { chooseCompany } from "@/lib/auth/actions";
import { signUpOpen } from "@/lib/auth/mode";
import { readNewCompany } from "@/lib/auth/session";
import { TEXT_LINK } from "../../(app)/people";
import { AuthPage } from "../../auth-parts";

export const metadata: Metadata = { title: "Your company" };

export default function ChooseCompanyPage() {
  return (
    <Suspense fallback={<AuthPage title="Your company" lead="Loading…">{null}</AuthPage>}>
      <Content />
    </Suspense>
  );
}

async function Content() {
  const who = await readNewCompany();
  if (who?.issuer !== EMAIL_ISSUER) redirect("/login");
  const companies = await companiesOf(who.email);
  const email = <strong className="break-words font-heading text-ink">{who.email}</strong>;

  if (!companies.length) {
    return (
      <AuthPage title="We can't find your company" lead={<>The code was right, but {email} isn&apos;t on any company&apos;s list.</>}>
        <Callout tone="info" title="What to do">Ask your IT team which email they have for you, or to add you. If you have another work email, try that one.</Callout>
        <div className="flex flex-wrap gap-2">
          <LinkButton render={<Link href="/login" />}>Try another email</LinkButton>
          {signUpOpen() && <LinkButton render={<Link href="/signup/company" />}>Create a new company</LinkButton>}
        </div>
      </AuthPage>
    );
  }
  const isNew = companies.some((c) => !c.joined);
  return (
    <AuthPage title={companies.length === 1 ? "Is this your company?" : "Choose your company"} lead={<>{email} is on {companies.length === 1 ? "this company's list" : `the lists of ${companies.length} companies`}.</>}>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {companies.map((c) => (
          <li key={c.employeeId}>
            <Card>
              <CardBody className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 flex-col">
                  <CardTitle>{c.company}</CardTitle>
                  <CardSub>{c.joined ? "You've signed in here before" : "Your first time here"}</CardSub>
                </div>
                <form action={chooseCompany}>
                  <input type="hidden" name="employeeId" value={c.employeeId} />
                  <Button type="submit" variant={c.joined ? "primary" : "secondary"} icon={<SignInIcon />} aria-label={`${c.joined ? "Open" : "Join"} ${c.company}`}>{c.joined ? "Open" : "Join"}</Button>
                </form>
              </CardBody>
            </Card>
          </li>
        ))}
      </ul>
      {isNew && <p className="m-0 text-small text-ink-2">Only join a company you work for. Its IT team can see the tickets and requests you make there.</p>}
      <p className="m-0 text-small text-ink-2">
        {signUpOpen() && <><Link className={TEXT_LINK} href="/signup/company">Create a new company</Link>{" or "}</>}
        <Link className={TEXT_LINK} href="/login">use a different email</Link>
      </p>
    </AuthPage>
  );
}
