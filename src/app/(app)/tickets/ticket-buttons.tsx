"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Dialog, DialogClose, Field, Select, Textarea, toast } from "@/components";
import { TICKET_PRIORITIES, type TicketPriority } from "@/lib/domain";
import type { TicketAction } from "@/lib/tickets";
import { changePriority, updateTicket } from "./actions";

type Props = { ticketId: string; number: number; started: boolean; onHold: boolean; installApp?: string; request: boolean; requester: string };

/** Start, finish, wait, or say no: deny a request, or close a problem that can't be fixed. Waiting and saying no need a reason. */
export function TicketButtons({ ticketId, number, started, onHold, installApp, request, requester }: Props) {
  const [pending, startTransition] = useTransition();
  const [asking, setAsking] = useState<"NO" | "HOLD" | null>(null);
  const [note, setNote] = useState("");

  function run(action: TicketAction) {
    startTransition(async () => {
      const result = await updateTicket({ ticketId, action, note: action === "NO" || action === "HOLD" ? note.trim() : undefined });
      toast(result.message, { tone: result.ok ? (action === "DONE" ? "success" : "neutral") : "danger" });
      if (result.ok) { setAsking(null); setNote(""); }
    });
  }
  const hold = asking === "HOLD";

  return (
    <div className="flex flex-col items-stretch gap-1.5">
      <Button size="sm" variant="primary" disabled={pending} onClick={() => run("DONE")}>
        {installApp ? "Mark installed" : "Mark done"}
      </Button>
      {(onHold || !started) && (
        <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(onHold ? "RESUME" : "START")}>
          {onHold ? "Continue" : "Start"}
        </Button>
      )}
      {!onHold && <Button size="sm" variant="ghost" disabled={pending} onClick={() => setAsking("HOLD")}>Hold</Button>}
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => setAsking("NO")}>{request ? "Deny" : "Can't do it"}</Button>
      <Dialog
        open={asking !== null}
        onOpenChange={(open) => { if (!open) setAsking(null); }}
        title={hold ? `Put ticket #${number} on hold?` : request ? `Deny ticket #${number}?` : `Close ticket #${number} without doing it?`}
        description={hold
          ? `For when you're waiting for something you can't speed up. The time limit stops, and ${requester} sees your reason.`
          : `${requester} will see your reason on their My requests page.${installApp ? ` Their ${installApp} access is removed.` : ""}`}
        size="sm"
        footer={
          <>
            <DialogClose render={<Button variant="ghost">Cancel</Button>} />
            <Button variant={hold ? "primary" : "danger"} disabled={pending || note.trim().length < 3} onClick={() => run(asking!)}>
              {hold ? "Put on hold" : request ? "Deny and close" : "Close ticket"}
            </Button>
          </>
        }
      >
        <Field label="Reason" hint={hold ? "At least 3 characters, for example: Waiting for the new screen to arrive." : "At least 3 characters, for example: Not enough disk space, a new laptop is coming."}>
          <Textarea value={note} onValueChange={setNote} maxLength={300} rows={2} />
        </Field>
      </Dialog>
    </div>
  );
}

const words = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();
const PRIORITY_TONE = { LOW: "neutral", MEDIUM: "neutral", HIGH: "warning", URGENT: "danger" } as const;
const OPTIONS = [...TICKET_PRIORITIES].reverse().map((p) => ({ value: p, label: words(p) }));

/** The agent only guesses how urgent something is. IT decides. */
export function Priority({ ticketId, number, value }: { ticketId: string; number: number; value: TicketPriority }) {
  const [pending, startTransition] = useTransition();
  return (
    <Select
      label={`Priority of ticket #${number}`}
      hideLabel
      density="compact"
      renderValue={(o) => <Badge tone={PRIORITY_TONE[value]}>{o?.label ?? value}</Badge>}
      menuWidth={140}
      value={value}
      disabled={pending}
      onValueChange={(p) => startTransition(async () => {
        const r = await changePriority(ticketId, p as TicketPriority);
        toast(r.message, { tone: r.ok ? "neutral" : "danger" });
      })}
      groups={[{ options: OPTIONS }]}
    />
  );
}

/** Keeps the time left right while the page stays open. */
export function KeepFresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, 60_000);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}
