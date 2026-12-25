import { Suspense } from "react";
import { requirePage } from "@/lib/auth/current-user";
import { Loading, NoAccess, PageShell } from "../../page-shell";
import { UploadFlow } from "../../upload/upload-flow";

export default function UploadAccessPage() {
  return (
    <PageShell title="Upload who has which app">
      <Suspense fallback={<Loading />}><Content /></Suspense>
    </PageShell>
  );
}

async function Content() {
  const { user, allowed } = await requirePage("people");
  if (!allowed) return <NoAccess page="People" role={user.role} />;
  return (
    <>
      <p className="m-0 text-ink-2">For access people had before you started here. It’s recorded as it is: no approvals and no messages. Add the apps in Settings first.</p>
      <UploadFlow kind="access" template="/templates/app-access.csv" doneHref="/people" />
    </>
  );
}
