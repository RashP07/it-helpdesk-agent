import { Suspense } from "react";
import { requirePage } from "@/lib/auth/current-user";
import { Loading, NoAccess, PageShell } from "../../page-shell";
import { UploadFlow } from "../../upload/upload-flow";

export default function UploadDevicesPage() {
  return (
    <PageShell title="Upload devices">
      <Suspense fallback={<Loading />}><Content /></Suspense>
    </PageShell>
  );
}

async function Content() {
  const { user, allowed } = await requirePage("devices");
  if (!allowed) return <NoAccess page="Devices" role={user.role} />;
  return (
    <>
      <p className="m-0 text-ink-2">Upload your list of laptops, monitors and phones. Then the agent can answer questions such as “is my laptop under warranty?”. Devices are recognised by serial number.</p>
      <UploadFlow kind="devices" template="/templates/devices.csv" doneHref="/devices" />
    </>
  );
}
