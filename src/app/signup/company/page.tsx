import { Suspense } from "react";
import { redirect } from "next/navigation";
import { colleagueIsHere } from "@/lib/auth/accounts";
import { readNewCompany } from "@/lib/auth/session";
import { AuthPage } from "../../auth-parts";
import { CompanyForm } from "./company-form";

export default function NewCompanyPage() {
  return (
    <AuthPage title="About your company" lead="You can add offices, departments, apps and people after this.">
      <Suspense fallback={<p className="text-small text-ink-3">Loading…</p>}>
        <Content />
      </Suspense>
    </AuthPage>
  );
}

async function Content() {
  const identity = await readNewCompany();
  if (!identity) redirect("/signup");
  return <CompanyForm email={identity.email} name={identity.name} colleague={await colleagueIsHere(identity)} />;
}
