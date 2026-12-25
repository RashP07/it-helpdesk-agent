"use client";

import { useState, useTransition } from "react";
import { PlusIcon, TrashIcon } from "@phosphor-icons/react";
import {
  Badge, Button, Callout, Card, CheckboxChoice, Dialog, DialogClose, Field, IconButton, Input, Select, SwitchChoice,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow, toast,
} from "@/components";
import type { Risk } from "@/lib/domain";
import type { AppInput, Result } from "@/lib/settings";
import { addDepartment, addOffice, removeApp, removeDepartment, removeOffice, saveApp, setOrgAdmin } from "./actions";

function useRun() {
  const [pending, start] = useTransition();
  const run = (act: () => Promise<Result>, after?: () => void) =>
    start(async () => {
      const r = await act();
      toast(r.message, { tone: r.ok ? "success" : "danger" });
      if (r.ok) after?.();
    });
  return { pending, run };
}

type Item = { id: string; name: string; note?: string };

/** A short list of names you can add to and remove from. Used for offices and departments. */
export function NameList({ kind, items }: { kind: "office" | "department"; items: Item[] }) {
  const [name, setName] = useState("");
  const { pending, run } = useRun();
  const add = kind === "office" ? addOffice : addDepartment;
  const remove = kind === "office" ? removeOffice : removeDepartment;
  return (
    <div className="flex flex-col gap-3">
      <Card>
        <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
          {items.map((i) => (
            <li key={i.id} className="flex items-center gap-3 px-4 py-2">
              <span className="min-w-0 flex-1 truncate">{i.name}</span>
              <span className="text-small text-ink-3">{i.note}</span>
              <IconButton label={`Remove ${i.name}`} icon={<TrashIcon />} size="sm" disabled={pending} onClick={() => run(() => remove(i.id))} />
            </li>
          ))}
        </ul>
      </Card>
      <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); run(() => add(name), () => setName("")); }}>
        <Field label={`New ${kind}`}><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="off" /></Field>
        <Button type="submit" variant="secondary" icon={<PlusIcon />} disabled={pending || name.trim().length < 2}>Add</Button>
      </form>
    </div>
  );
}

export function Admins({ admins, others, me }: { admins: Item[]; others: { value: string; label: string; meta?: string }[]; me: string }) {
  const [who, setWho] = useState("");
  const { pending, run } = useRun();
  return (
    <div className="flex flex-col gap-3">
      <Card>
        <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
          {admins.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-4 py-2">
              <span className="min-w-0 flex-1 truncate">{a.name}{a.id === me && <span className="text-ink-3"> (you)</span>}</span>
              <span className="text-small text-ink-3">{a.note}</span>
              <IconButton label={`Remove ${a.name} as company admin`} icon={<TrashIcon />} size="sm" disabled={pending || admins.length === 1} onClick={() => run(() => setOrgAdmin(a.id, false))} />
            </li>
          ))}
        </ul>
      </Card>
      {others.length > 0 && (
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1"><Select label="Make someone a company admin" value={who} onValueChange={setWho} groups={[{ options: [{ value: "", label: "Choose a person" }, ...others] }]} showMeta /></div>
          <Button variant="secondary" icon={<PlusIcon />} disabled={pending || !who} onClick={() => run(() => setOrgAdmin(who, true), () => setWho(""))}>Add</Button>
        </div>
      )}
    </div>
  );
}

const RISKS: { value: Risk; label: string; description: string }[] = [
  { value: "LOW", label: "Low risk", description: "Given at once" },
  { value: "MEDIUM", label: "Medium risk", description: "Their manager approves" },
  { value: "HIGH", label: "High risk", description: "Their manager and an IT admin approve" },
];
const RISK_TONE = { LOW: "neutral", MEDIUM: "info", HIGH: "warning" } as const;
const NEW_APP: AppInput = { id: null, name: "", description: "", risk: "MEDIUM", allStaff: true, needsInstall: false, departmentIds: [] };

export function Apps({ apps, departments }: { apps: (AppInput & { id: string })[]; departments: Item[] }) {
  const dept = (id: string) => departments.find((d) => d.id === id)?.name ?? id;
  return (
    <div className="flex flex-col gap-3">
      {apps.length === 0 ? (
        <Callout tone="info" title="No apps yet">Add the apps your people ask for. Until then the agent can answer questions and open tickets, but it can&apos;t give anyone access.</Callout>
      ) : (
        <Table>
          <TableHeader>
            <TableRow><TableHead>App</TableHead><TableHead>Risk</TableHead><TableHead>Who can ask</TableHead><TableHead><span className="sr-only">Change</span></TableHead></TableRow>
          </TableHeader>
          <TableBody>
            {apps.map((a) => (
              <TableRow key={a.id}>
                <TableCell>{a.name}</TableCell>
                <TableCell><Badge tone={RISK_TONE[a.risk]}>{a.risk.toLowerCase()}</Badge></TableCell>
                <TableCell className="text-ink-2">{a.allStaff ? "Everyone" : a.departmentIds.map(dept).join(", ")}</TableCell>
                <TableCell align="end"><AppDialog app={a} departments={departments} trigger={<Button variant="ghost" size="sm">Change</Button>} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <div><AppDialog app={NEW_APP} departments={departments} trigger={<Button variant="secondary" icon={<PlusIcon />}>Add an app</Button>} /></div>
    </div>
  );
}

function AppDialog({ app, departments, trigger }: { app: AppInput; departments: Item[]; trigger: React.ReactElement }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(app);
  const { pending, run } = useRun();
  const set = (part: Partial<AppInput>) => setV({ ...v, ...part });
  const close = () => setOpen(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => { setOpen(o); if (o) setV(app); }}
      trigger={trigger}
      title={app.id ? `Change ${app.name}` : "Add an app"}
      description="These are the rules the agent follows. People who already have the app keep it."
      size="md"
      footer={
        <>
          {app.id && <Button variant="danger" disabled={pending} onClick={() => run(() => removeApp(app.id!), close)}>Remove</Button>}
          <DialogClose render={<Button variant="ghost">Cancel</Button>} />
          <Button variant="primary" disabled={pending} onClick={() => run(() => saveApp(v), close)}>{app.id ? "Save changes" : "Add app"}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Name"><Input value={v.name} onChange={(e) => set({ name: e.target.value })} maxLength={40} placeholder="Figma" autoComplete="off" /></Field>
        <Field label="What it's for"><Input value={v.description} onChange={(e) => set({ description: e.target.value })} maxLength={120} placeholder="Design files" autoComplete="off" /></Field>
        <Select label="Risk" value={v.risk} onValueChange={(risk) => set({ risk })} groups={[{ options: RISKS }]} />
        <SwitchChoice label="IT installs it on the laptop" description="Opens a ticket for IT once access is given." checked={v.needsInstall} onCheckedChange={(needsInstall) => set({ needsInstall })} />
        <SwitchChoice label="Everyone can ask for it" checked={v.allStaff} onCheckedChange={(allStaff) => set({ allStaff })} />
        {!v.allStaff && (
          <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
            <legend className="mb-1 text-small font-heading">Only these departments</legend>
            {departments.map((d) => (
              <CheckboxChoice
                key={d.id}
                label={d.name}
                checked={v.departmentIds.includes(d.id)}
                onCheckedChange={(on) => set({ departmentIds: on ? [...v.departmentIds, d.id] : v.departmentIds.filter((x) => x !== d.id) })}
              />
            ))}
          </fieldset>
        )}
      </div>
    </Dialog>
  );
}
