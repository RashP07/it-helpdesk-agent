import { Suspense } from "react";
import { Sidebar } from "./sidebar";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <aside className="flex shrink-0 flex-col border-b border-line bg-surface md:sticky md:top-0 md:h-dvh md:w-64 md:border-r md:border-b-0">
        <Suspense fallback={<div className="p-4 text-small text-ink-3">Loading…</div>}>
          <Sidebar />
        </Suspense>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">{children}</main>
    </div>
  );
}
