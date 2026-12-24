"use client";

import { useState, useTransition } from "react";
import { Button, Dialog, DialogClose, Field, Textarea, toast } from "@/components";
import { decideRequest } from "./actions";

/** Approve straight away; Deny asks for a short reason, which the requester sees. */
export function DecisionButtons({ kind, id, requester, what }: { kind: "app" | "ticket"; id: string; requester: string; what: string }) {
  const [pending, startTransition] = useTransition();
  const [denyOpen, setDenyOpen] = useState(false);
  const [note, setNote] = useState("");
  const tooShort = note.trim().length < 3;

  function run(decision: "APPROVE" | "DENY") {
    startTransition(async () => {
      const result = await decideRequest({ kind, id, decision, note: decision === "DENY" ? note.trim() : undefined });
      toast(result.message, { tone: result.ok ? (decision === "APPROVE" ? "success" : "neutral") : "danger" });
      if (result.ok) setDenyOpen(false);
    });
  }

  return (
    <div className="flex justify-end gap-1.5">
      <Button size="sm" variant="primary" disabled={pending} onClick={() => run("APPROVE")}>
        Approve
      </Button>
      <Dialog
        open={denyOpen}
        onOpenChange={setDenyOpen}
        trigger={<Button size="sm" variant="secondary" disabled={pending}>Deny</Button>}
        title={`Deny ${what} for ${requester}?`}
        description={`${requester} will see your reason on their My requests page.`}
        size="sm"
        footer={
          <>
            <DialogClose render={<Button variant="ghost">Cancel</Button>} />
            <Button variant="danger" disabled={pending || tooShort} onClick={() => run("DENY")}>
              Deny request
            </Button>
          </>
        }
      >
        <Field label="Reason" hint="At least 3 characters, for example: Use the viewer seat instead.">
          <Textarea value={note} onValueChange={setNote} maxLength={300} rows={2} />
        </Field>
      </Dialog>
    </div>
  );
}
