"use client";

import { useState } from "react";
import { Button, Card, CardBody } from "@/components";
import { PersonPicker } from "../../person-picker";
import { chooseManagers, chooseOwners, dismissItems } from "../../upload/actions";
import { useRun } from "../../use-run";
import type { PersonOption } from "../actions";

export type Group = { key: string; kind: "MANAGER" | "OWNER" | "ROW"; written: string; problem: string; itemIds: string[]; about: string[] };

export function FixGroup({ group: g }: { group: Group }) {
  const [who, setWho] = useState<PersonOption | null>(null);
  const { pending, run } = useRun();
  const more = g.itemIds.length - g.about.length;
  const save = () => run(() => (g.kind === "MANAGER" ? chooseManagers({ itemIds: g.itemIds, managerId: who!.value }) : chooseOwners({ itemIds: g.itemIds, ownerId: who!.value })));
  return (
    <Card>
      <CardBody className="flex flex-col gap-3">
        <div className="min-w-0">
          <p className="m-0 break-words">{g.about.join(", ")}{more > 0 && ` and ${more} more`}</p>
          <p className="m-0 break-words text-small text-ink-2">{g.problem}</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          {g.kind !== "ROW" && (
            <>
              <div className="min-w-56 flex-1"><PersonPicker label={g.kind === "MANAGER" ? "Manager" : "Who has it"} value={who} onChange={setWho} approversOnly={g.kind === "MANAGER"} coming={g.kind !== "MANAGER"} /></div>
              <Button variant="primary" disabled={pending || !who} onClick={save}>Save</Button>
            </>
          )}
          <Button variant="ghost" disabled={pending} onClick={() => run(() => dismissItems(g.itemIds))}>{g.kind === "ROW" ? "Take off the list" : "Leave it empty"}</Button>
        </div>
      </CardBody>
    </Card>
  );
}
