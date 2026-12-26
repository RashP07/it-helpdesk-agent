"use client";

import { useState } from "react";
import { KeyIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";
import {
  Combobox,
  Badge, Button, Callout, Card, CheckboxChoice, CopyButton, Dialog, DialogClose, Field, IconButton, Input, Select, SwitchChoice,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components";
import type { Risk } from "@/lib/domain";
import type { AppInput } from "@/lib/settings";
import type { PersonOption } from "../people/actions";
import { PersonPicker } from "../person-picker";
import { useRun } from "../use-run";
import { setOfficeTimeZone, setTimeZone, addDepartment, addOffice, makeHrKey, removeApp, removeDepartment, removeHrKey, removeOffice, saveApp, setBackupApprover, setOrgAdmin } from "./actions";

type Item = { id: string; name: string; note?: string; /** An office's own time zone. */ timeZone?: string | null };

/** The HR system's key: shown once when it's made. `made` says who made the current one, or is null. */
export function HrKey({ made }: { made: string | null }) {
  const [key, setKey] = useState<string | null>(null);
  const [asking, setAsking] = useState<"replace" | "remove" | null>(null);
  const { pending, run } = useRun();
  const make = () => run(async () => {
    const r = await makeHrKey();
    if (r.key) setKey(r.key);
    return r;
  }, () => setAsking(null));

  if (key) {
    return (
      <Callout tone="success" title="Copy this key into your HR system">
        <div className="flex flex-col gap-2">
          <span>Treat it like a password: with it, someone can add, move and remove people. You won&apos;t see it again after you leave this page.</span>
          <div className="flex items-end gap-2">
            <Field label="HR key"><Input readOnly value={key} onFocus={(e) => e.currentTarget.select()} /></Field>
            <CopyButton label="Copy HR key" text={() => key} />
          </div>
        </div>
      </Callout>
    );
  }
  if (!made) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 text-small text-ink-2">Not connected.</p>
        <Button variant="secondary" icon={<KeyIcon />} disabled={pending} onClick={make}>Make an HR key</Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="m-0 text-small text-ink-2">{made}</p>
      <div className="flex gap-2">
        <Button variant="secondary" disabled={pending} onClick={() => setAsking("replace")}>Replace key</Button>
        <Button variant="ghost" disabled={pending} onClick={() => setAsking("remove")}>Remove</Button>
      </div>
      <Dialog
        open={asking !== null}
        onOpenChange={(open) => { if (!open) setAsking(null); }}
        title={asking === "remove" ? "Remove the HR key?" : "Replace the HR key?"}
        description="The current key stops working at once. Changes from your HR system won't arrive until it has a new key."
        footer={
          <>
            <DialogClose render={<Button variant="ghost">Cancel</Button>} />
            {asking === "remove"
              ? <Button variant="danger" disabled={pending} onClick={() => run(removeHrKey, () => setAsking(null))}>Remove key</Button>
              : <Button disabled={pending} onClick={make}>Replace key</Button>}
          </>
        }
      >
        <p className="m-0 text-small text-ink-2">People already in the app stay as they are.</p>
      </Dialog>
    </div>
  );
}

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
              {kind === "office" && <OfficeZone office={i} />}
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

export function Admins({ admins, me }: { admins: Item[]; me: string }) {
  const [who, setWho] = useState<PersonOption | null>(null);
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
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1"><PersonPicker label="Make someone a company admin" value={who} onChange={setWho} exclude={admins.map((a) => a.id)} /></div>
        <Button variant="secondary" icon={<PlusIcon />} disabled={pending || !who} onClick={() => run(() => setOrgAdmin(who!.value, true), () => setWho(null))}>Add</Button>
      </div>
    </div>
  );
}

/** Who decides requests from people without a manager. */
export function BackupApprover({ current }: { current: Item | null }) {
  const [who, setWho] = useState<PersonOption | null>(null);
  const { pending, run } = useRun();
  if (current) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 text-small text-ink-2">{current.name}, {current.note}</p>
        <Button variant="secondary" disabled={pending} onClick={() => run(() => setBackupApprover(null))}>Remove</Button>
      </div>
    );
  }
  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1"><PersonPicker label="Backup approver" placeholder="Search managers and IT admins" value={who} onChange={setWho} approversOnly /></div>
      <Button variant="secondary" disabled={pending || !who} onClick={() => run(() => setBackupApprover(who!.value), () => setWho(null))}>Choose</Button>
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

const SAME = "same";
/** For an office in another time zone. */
function OfficeZone({ office }: { office: Item }) {
  const [open, setOpen] = useState(false);
  const [zone, setZone] = useState(office.timeZone ?? SAME);
  const { pending, run } = useRun();
  const [all] = useState(() => [{ value: SAME, label: "Same as the company" }, ...[...new Set([...(office.timeZone ? [office.timeZone] : []), "UTC", ...zones()])].map((z) => ({ value: z, label: z.replaceAll("_", " ") }))]);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => { setOpen(o); if (o) setZone(office.timeZone ?? SAME); }}
      trigger={<Button variant="ghost" size="sm" aria-label={`Time zone of ${office.name}`}>{office.timeZone ? office.timeZone.split("/").pop()!.replaceAll("_", " ") : "Time zone"}</Button>}
      title={`Time zone of ${office.name}`}
      description="Decides when a first day begins and a last day is over for the people there."
      size="sm"
      footer={
        <>
          <DialogClose render={<Button variant="ghost">Cancel</Button>} />
          <Button variant="primary" disabled={pending || zone === (office.timeZone ?? SAME)} onClick={() => run(() => setOfficeTimeZone(office.id, zone === SAME ? null : zone), () => setOpen(false))}>Save</Button>
        </>
      }
    >
      <Combobox label="Time zone" placeholder="Search, for example Kolkata" emptyText="Nothing matches. Try the nearest big city." options={all} value={zone} onValueChange={(z) => z && setZone(z)} />
    </Dialog>
  );
}

const zones = () => Intl.supportedValuesOf("timeZone");
export function TimeZone({ current, now }: { current: string; now: string }) {
  const [zone, setZone] = useState(current);
  const { pending, run } = useRun();
  const [all] = useState(() => [...new Set([current, "UTC", ...zones()])].map((z) => ({ value: z, label: z.replaceAll("_", " ") })));
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); run(() => setTimeZone(zone)); }}>
      <div className="min-w-56 flex-1"><Combobox label="Time zone" hint={`There it's ${now} now.`} placeholder="Search, for example Kolkata" emptyText="Nothing matches. Try the nearest big city." options={all} value={zone} onValueChange={(z) => z && setZone(z)} /></div>
      <Button type="submit" variant="secondary" disabled={pending || zone === current}>Save</Button>
    </form>
  );
}
