"use client";

import { Button, Callout } from "@/components";

// Shown when a page can't load, most often because the database isn't reachable.
// The details stay in the server log; people get a plain message and a way to retry.
export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-6 py-8">
      <Callout tone="danger" title="This page couldn't load">
        The helpdesk couldn&apos;t reach its data just now. Please try again in a minute. If it keeps happening, contact the IT desk.
      </Callout>
      <div>
        <Button variant="secondary" onClick={reset}>Try again</Button>
      </div>
    </div>
  );
}
