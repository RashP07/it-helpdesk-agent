"use client";

import { useState } from "react";
import { Button, Field, Input } from "@/components";
import { chooseStandIn, removeStandIn, type PersonOption } from "./people/actions";
import { PersonPicker } from "./person-picker";
import { useRun } from "./use-run";

type Props = {
  employeeId: string;
  /** "You" on their own page. */
  who: string;
  current: { name: string; from: string; until: string } | null;
  today: string;
};

/** Who decides this person's requests while they're away. */
export function StandInCard({ employeeId, who, current, today }: Props) {
  const [person, setPerson] = useState<PersonOption | null>(null);
  const [from, setFrom] = useState(today);
  const [until, setUntil] = useState("");
  const { pending, run } = useRun();

  if (current) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 text-small text-ink-2">
          {current.name} stands in for {who === "You" ? "you" : who} from {current.from} to {current.until}.
        </p>
        <Button variant="secondary" disabled={pending} onClick={() => run(() => removeStandIn(employeeId))}>Remove stand-in</Button>
      </div>
    );
  }
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => { e.preventDefault(); if (person) run(() => chooseStandIn({ employeeId, standInId: person.value, from, until }), () => setPerson(null)); }}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <PersonPicker label="Stand-in" value={person} onChange={setPerson} approversOnly exclude={[employeeId]} />
        <Field label="First day"><Input type="date" value={from} min={today} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Last day"><Input type="date" value={until} min={from} onChange={(e) => setUntil(e.target.value)} /></Field>
      </div>
      <div><Button type="submit" variant="secondary" disabled={pending || !person || !from || !until}>Set stand-in</Button></div>
    </form>
  );
}
