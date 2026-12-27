import { Suspense } from "react";
import { requirePage } from "@/lib/auth/current-user";
import { Loading, NoAccess, PageShell } from "../../page-shell";
import { UploadFlow } from "../../upload/upload-flow";

export default function UploadPeoplePage() {
  return (
    <PageShell title="Upload employees">
      <Suspense fallback={<Loading />}><Content /></Suspense>
    </PageShell>
  );
}

async function Content() {
  const { user, allowed } = await requirePage("people");
  if (!allowed) return <NoAccess page="People" role={user.role} />;
  return (
    <>
      <p className="m-0 text-ink-2">Export the list from your HR system and upload it, as often as you like. People are recognised by employee number or email, so nobody comes in twice. Nobody gets a ticket or a message, but everyone on the list can sign in with their work email from then on. Invite them when you want them to know.</p>
      <UploadFlow kind="people" template="/templates/employees.csv" doneHref="/people" />
    </>
  );
}
