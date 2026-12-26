"use client";

import { useState } from "react";
import { PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { Button, Card, CheckboxChoice, Field, IconButton, Input, NumberField, SwitchChoice } from "@/components";
import type { LimitsInput } from "@/lib/settings";
import { useRun } from "../use-run";
import { addHoliday, removeHoliday, setLimits, setWorkHours } from "./actions";

const DAYS = [[1, "Monday"], [2, "Tuesday"], [3, "Wednesday"], [4, "Thursday"], [5, "Friday"], [6, "Saturday"], [0, "Sunday"]] as const;

export function WorkHours(current: { days: number[]; from: string; until: string }) {
  const [days, setDays] = useState(current.days);
  const [from, setFrom] = useState(current.from);
  const [until, setUntil] = useState(current.until);
  const { pending, run } = useRun();
  const same = from === current.from && until === current.until && [...days].sort().join() === [...current.days].sort().join();
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); run(() => setWorkHours({ days, from, until })); }}>
      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
        <legend className="mb-1 text-small font-heading">Working days</legend>
        <div className="grid grid-cols-2 gap-x-4 sm:grid-cols-4">
          {DAYS.map(([n, name]) => (
            <CheckboxChoice key={n} label={name} checked={days.includes(n)} onCheckedChange={(on) => setDays(on ? [...days, n] : days.filter((d) => d !== n))} />
          ))}
        </div>
      </fieldset>
      <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <Field label="From"><Input type="time" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Until"><Input type="time" value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
        <Button type="submit" variant="secondary" disabled={pending || same || !days.length || !from || !until}>Save</Button>
      </div>
    </form>
  );
}

const SHOWN = 12;
export function Holidays({ coming, past }: { coming: { id: string; name: string; day: string; weekday: string }[]; past: number }) {
  const [name, setName] = useState("");
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  const [all, setAll] = useState(false);
  const { pending, run } = useRun();
  return (
    <div className="flex flex-col gap-3">
      <Card>
        {coming.length === 0 ? <p className="m-0 px-4 py-3 text-small text-ink-2">No holidays ahead. Add the ones for the coming year.</p> : (
          <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {(all ? coming : coming.slice(0, SHOWN)).map((h) => (
              <li key={h.id} className="flex items-center gap-3 px-4 py-2">
                <span className="min-w-0 flex-1 truncate">{h.name}</span>
                <span className="text-end text-small text-ink-3">{h.weekday}, {h.day}</span>
                <IconButton label={`Remove ${h.name}, ${h.day}`} icon={<TrashIcon />} size="sm" disabled={pending} onClick={() => run(() => removeHoliday(h.id))} />
              </li>
            ))}
          </ul>
        )}
      </Card>
      {coming.length > SHOWN && !all && <div><Button variant="ghost" size="sm" onClick={() => setAll(true)}>Show all {coming.length}</Button></div>}
      {past > 0 && <p className="m-0 text-caption text-ink-3">{past} earlier {past === 1 ? "day is" : "days are"} kept for the record.</p>}
      <form
        className="grid grid-cols-2 items-end gap-3 sm:grid-cols-[2fr_1fr_1fr_auto]"
        onSubmit={(e) => { e.preventDefault(); run(() => addHoliday({ name, from, until: until || undefined }), () => { setName(""); setFrom(""); setUntil(""); }); }}
      >
        <div className="col-span-2 sm:col-span-1"><Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Republic Day" autoComplete="off" /></Field></div>
        <Field label="Day"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Until (optional)"><Input type="date" value={until} min={from} onChange={(e) => setUntil(e.target.value)} /></Field>
        <Button type="submit" variant="secondary" icon={<PlusIcon />} disabled={pending || name.trim().length < 2 || !from}>Add</Button>
      </form>
    </div>
  );
}

export function Limits({ current }: { current: LimitsInput }) {
  const [v, setV] = useState(current);
  const { pending, run } = useRun();
  const field = (key: "urgent" | "high" | "medium" | "low", label: string) => (
    <NumberField label={label} value={v[key]} onValueChange={(n) => setV({ ...v, [key]: n })} min={1} max={1000} unit="hours" />
  );
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); run(() => setLimits(v)); }}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {field("urgent", "Urgent")}{field("high", "High")}{field("medium", "Medium")}{field("low", "Low")}
      </div>
      <p className="m-0 text-caption text-ink-3">In hours. Leave one empty for no limit. Waiting for a manager&apos;s approval doesn&apos;t count, and neither does time on hold.</p>
      <SwitchChoice label="Urgent tickets also count nights, weekends and holidays" description="Only if someone in IT is on call then." checked={v.allHours} onCheckedChange={(allHours) => setV({ ...v, allHours })} />
      <div><Button type="submit" variant="secondary" disabled={pending || JSON.stringify(v) === JSON.stringify(current)}>Save limits</Button></div>
    </form>
  );
}
