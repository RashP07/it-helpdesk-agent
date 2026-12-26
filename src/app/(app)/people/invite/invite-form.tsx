"use client";

import { useState } from "react";
import { EnvelopeSimpleIcon } from "@phosphor-icons/react";
import { Button, Select } from "@/components";
import { useRun } from "../../use-run";
import { invitePeople } from "../actions";

type Choice = { id: string | null; name: string; n: number };
const EVERYONE = "*";

export function InviteForm({ choices }: { choices: Choice[] }) {
  const [who, setWho] = useState(EVERYONE);
  const { pending, run } = useRun();
  const n = choices.find((c) => (c.id ?? EVERYONE) === who)?.n ?? 0;
  return (
    <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); run(() => invitePeople({ departmentId: who === EVERYONE ? null : who })); }}>
      <div className="min-w-56 flex-1">
        <Select label="Who" value={who} onValueChange={setWho} groups={[{ options: choices.map((c) => ({ value: c.id ?? EVERYONE, label: c.name, meta: `${c.n.toLocaleString("en-IN")} to invite` })) }]} />
      </div>
      <Button type="submit" variant="primary" icon={<EnvelopeSimpleIcon />} disabled={pending || !n}>{n ? `Invite ${n.toLocaleString("en-IN")} ${n === 1 ? "person" : "people"}` : "Nobody to invite"}</Button>
    </form>
  );
}
