"use client";

import { useState, useTransition } from "react";
import { Button, Dialog, DialogClose, Field, Textarea, toast } from "@/components";
import type { TicketAction } from "@/lib/tickets";
import { updateTicket } from "./actions";

/** Start, finish, or say no: deny a request, or close a problem that can't be fixed. Saying no needs a reason. */
export function TicketButtons({ ticketId, number, started, installApp, request, requester }: { ticketId: string; number: number; started: boolean; installApp?: string; request: boolean; requester: string }) {
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");

  function run(action: TicketAction) {
    startTransition(async () => {
      const result = await updateTicket({ ticketId, action, note: action === "NO" ? note.trim() : undefined });
      toast(result.message, { tone: result.ok ? (action === "DONE" ? "success" : "neutral") : "danger" });
      if (result.ok) setOpen(false);
    });
  }

  return (
    <div className="flex flex-col items-stretch gap-1.5">
      <Button size="sm" variant="primary" disabled={pending} onClick={() => run("DONE")}>
        {installApp ? "Mark installed" : "Mark done"}
      </Button>
      {!started && (
        <Button size="sm" variant="secondary" disabled={pending} onClick={() => run("START")}>
          Start
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={setOpen}
        trigger={<Button size="sm" variant="ghost" disabled={pending}>{request ? "Deny" : "Can't do it"}</Button>}
        title={request ? `Deny ticket #${number}?` : `Close ticket #${number} without doing it?`}
        description={`${requester} will see your reason on their My requests page.${installApp ? ` Their ${installApp} access is removed.` : ""}`}
        size="sm"
        footer={
          <>
            <DialogClose render={<Button variant="ghost">Cancel</Button>} />
            <Button variant="danger" disabled={pending || note.trim().length < 3} onClick={() => run("NO")}>
              {request ? "Deny and close" : "Close ticket"}
            </Button>
          </>
        }
      >
        <Field label="Reason" hint="At least 3 characters, for example: Not enough disk space, a new laptop is coming.">
          <Textarea value={note} onValueChange={setNote} maxLength={300} rows={2} />
        </Field>
      </Dialog>
    </div>
  );
}
