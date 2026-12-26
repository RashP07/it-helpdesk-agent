"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { Button, Field, Input, Select } from "@/components";

/** Kept here too, because the server's list can't be loaded in the browser. */
export type FilterValues = { q: string; person: string; kind: string; result: string; from: string; to: string };
const NONE: FilterValues = { q: "", person: "", kind: "", result: "", from: "", to: "" };

const KIND_OPTIONS = [
  { value: "", label: "Everything" }, { value: "changes", label: "Everything except lookups" }, { value: "access", label: "App access" }, { value: "tickets", label: "Tickets" },
  { value: "people", label: "People and sign-in" }, { value: "devices", label: "Devices" }, { value: "settings", label: "Settings" }, { value: "content", label: "Articles and feedback" },
  { value: "audit", label: "Downloads of this log" }, { value: "lookups", label: "Looking things up" },
];
const RESULT_OPTIONS = [{ value: "", label: "Any result" }, { value: "done", label: "Done or approved" }, { value: "waiting", label: "Waiting" }, { value: "refused", label: "Denied or not allowed" }, { value: "failed", label: "Failed" }];

export function AuditFilters({ initial, personName }: { initial: FilterValues; personName: string | null }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [pending, start] = useTransition();
  const go = (next: FilterValues) => {
    setV(next);
    const params = new URLSearchParams(Object.entries({ ...next, q: next.q.trim() }).filter(([, x]) => x));
    start(() => router.replace(`/audit${params.size ? `?${params}` : ""}`));
  };
  const used = Object.values(initial).some(Boolean);
  return (
    <form className="flex flex-col gap-4" aria-label="Filter the audit log" onSubmit={(e) => { e.preventDefault(); go(v); }}>
      <div className="flex flex-wrap items-end gap-2">
        <Input className="min-w-56 flex-1" aria-label="Search the audit log" placeholder="A person, an app or a ticket number" lead={<MagnifyingGlassIcon />} value={v.q} maxLength={100} onChange={(e) => setV({ ...v, q: e.target.value })} />
        <Button type="submit" variant="secondary" disabled={pending}>Search</Button>
        {used && <Button type="button" variant="ghost" disabled={pending} onClick={() => go(NONE)}>Clear all</Button>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Select label="What" value={v.kind} onValueChange={(kind) => go({ ...v, kind })} groups={[{ options: KIND_OPTIONS }]} />
        <Select label="Result" value={v.result} onValueChange={(result) => go({ ...v, result })} groups={[{ options: RESULT_OPTIONS }]} />
        <Field label="From"><Input type="date" value={v.from} max={v.to || undefined} onChange={(e) => setV({ ...v, from: e.target.value })} onBlur={() => v.from !== initial.from && go(v)} /></Field>
        <Field label="Until"><Input type="date" value={v.to} min={v.from || undefined} onChange={(e) => setV({ ...v, to: e.target.value })} onBlur={() => v.to !== initial.to && go(v)} /></Field>
      </div>
      {personName && (
        <p className="m-0 flex flex-wrap items-center gap-2 text-small text-ink-2">
          Only what {personName} did, or what was done to them.
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => go({ ...v, person: "" })}>Show everyone</Button>
        </p>
      )}
    </form>
  );
}
