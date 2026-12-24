import { Badge, Callout } from "@/components";

export function PageShell({ title, stage, children }: { title: string; stage?: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 py-8">
      <div className="flex items-center gap-3">
        <h1 className="text-h1 font-heading">{title}</h1>
        {stage && <Badge>{stage}</Badge>}
      </div>
      {children}
    </div>
  );
}

/** Shown when someone opens a page their role doesn't allow (e.g. by typing the URL). */
export function NoAccess({ page, role }: { page: string; role: string }) {
  return (
    <Callout tone="danger" title={`You don't have access to ${page}`}>
      This page is for other roles. Your role ({role.replace("_", " ").toLowerCase()}) can&apos;t open it. If you
      think you need it, ask IT in the chat.
    </Callout>
  );
}

export function Loading() {
  return <p className="text-small text-ink-3">Loading…</p>;
}
