"use client";

import { useState } from "react";
import { Button, Field, Input } from "@/components";
import { useRun } from "../use-run";
import { saveLastDay } from "./actions";

/** A last day that's already known, such as the end of a contract. */
export function LastDay({ employeeId, name, current }: { employeeId: string; name: string; current: { day: string; said: string } | null }) {
  const [day, setDay] = useState(current?.day ?? "");
  const { pending, run } = useRun();
  const first = name.split(" ")[0];
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); run(() => saveLastDay({ employeeId, endsOn: day })); }}>
      <p className="m-0 text-small text-ink-2">
        {current ? `${first}'s last day is ${current.said}. They're offboarded automatically after that day.` : `If you already know it, ${first} is offboarded automatically after that day. ${first} isn't told by the app.`}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Last day"><Input type="date" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
        <Button type="submit" variant="secondary" disabled={pending || !day || day === current?.day}>{current ? "Change last day" : "Set last day"}</Button>
        {current && <Button variant="ghost" disabled={pending} onClick={() => run(() => saveLastDay({ employeeId, endsOn: null }), () => setDay(""))}>Remove it</Button>}
      </div>
    </form>
  );
}
