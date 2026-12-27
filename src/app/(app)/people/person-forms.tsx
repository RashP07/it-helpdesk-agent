"use client";

import { useState } from "react";
import Link from "next/link";
import { PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { Badge, Button, Card, Field, IconButton, Input, Select } from "@/components";
import { TEXT_LINK } from "../people";
import { useRun } from "../use-run";
import { recordPersonApp, removePersonApp, saveDetails } from "./actions";

type Details = { id: string; name: string; email: string; employeeNumber: string | null };

/** Name, email and employee number. A new email is where their sign-in codes go. */
export function DetailsForm({ person, connected }: { person: Details; connected: boolean }) {
  const [v, setV] = useState({ name: person.name, email: person.email, employeeNumber: person.employeeNumber ?? "" });
  const { pending, run } = useRun();
  const newEmail = v.email.trim().toLowerCase() !== person.email;
  const changed = newEmail || v.name !== person.name || v.employeeNumber !== (person.employeeNumber ?? "");
  const set = (key: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [key]: e.target.value });
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); run(() => saveDetails({ employeeId: person.id, ...v })); }}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Full name"><Input value={v.name} onChange={set("name")} maxLength={100} autoComplete="off" /></Field>
        <Field label="Work email" hint={newEmail && connected ? "They'll be signed out. From then on their codes go to this email, so check it well." : undefined}><Input type="email" value={v.email} onChange={set("email")} maxLength={200} autoComplete="off" /></Field>
        <Field label="Employee number" optional><Input value={v.employeeNumber} onChange={set("employeeNumber")} maxLength={40} autoComplete="off" /></Field>
      </div>
      <div><Button type="submit" variant="secondary" disabled={pending || !changed}>Save details</Button></div>
    </form>
  );
}

type AppRow = { id: string; name: string; risk: string };
type HasApp = AppRow & { why: string; story?: string };

/** Which apps they have. "Record" is for access from before this system: nothing is approved or installed. */
export function PersonApps({ employeeId, has, others }: { employeeId: string; has: HasApp[]; others: AppRow[] }) {
  const [appId, setAppId] = useState("");
  const { pending, run } = useRun();
  return (
    <div className="flex flex-col gap-3">
      {has.length > 0 && (
        <Card>
          <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {has.map((a) => (
              <li key={a.id} className="flex items-center gap-3 px-4 py-2">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{a.name}</span>
                  <span className="text-caption text-ink-3">{a.story ? <Link className={TEXT_LINK} href={a.story} aria-label={`Why they have ${a.name}: ${a.why.toLowerCase()}`}>{a.why}</Link> : a.why}</span>
                </span>
                {a.risk === "HIGH" && <Badge tone="warning">high risk</Badge>}
                <IconButton label={`Remove ${a.name}`} icon={<TrashIcon />} size="sm" disabled={pending} onClick={() => run(() => removePersonApp({ employeeId, appId: a.id }))} />
              </li>
            ))}
          </ul>
        </Card>
      )}
      {others.length > 0 && (
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Select label="Record an app they already have" value={appId} onValueChange={setAppId} groups={[{ options: [{ value: "", label: "Choose an app" }, ...others.map((a) => ({ value: a.id, label: a.name }))] }]} />
          </div>
          <Button variant="secondary" icon={<PlusIcon />} disabled={pending || !appId} onClick={() => run(() => recordPersonApp({ employeeId, appId }), () => setAppId(""))}>Record</Button>
        </div>
      )}
    </div>
  );
}
