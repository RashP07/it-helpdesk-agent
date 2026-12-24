"use client";

import { Callout } from "@/components";
import type { Preview } from "./actions";

/** What a change will do, shown before it's confirmed. */
export function PreviewBox({ preview }: { preview: Preview | null }) {
  if (!preview) return null;
  if (preview.errors.length) {
    return (
      <Callout tone="danger" title="This change can't be made">
        <ul className="m-0 list-disc ps-5">{preview.errors.map((e) => <li key={e}>{e}</li>)}</ul>
      </Callout>
    );
  }
  return (
    <Callout tone="info" title="This will happen">
      <ul className="m-0 list-disc ps-5">{preview.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
    </Callout>
  );
}
