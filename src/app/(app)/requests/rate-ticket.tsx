"use client";

import { useState, useTransition } from "react";
import { Button, toast } from "@/components";
import { sendFeedback } from "../feedback/actions";
import { BadDialog } from "../feedback/bad-dialog";

/** "Did this help?" under a ticket IT has closed. `vote` is what they said since it was last closed. */
export function RateTicket({ ticketId, number, vote }: { ticketId: string; number: number; vote: string | null }) {
  const [asking, setAsking] = useState(false);
  const [changing, setChanging] = useState(false);
  const [pending, start] = useTransition();
  const good = () => start(async () => {
    const r = await sendFeedback({ about: "TICKET", id: ticketId, vote: "GOOD" });
    toast(r.message, { tone: r.ok ? "success" : "danger" });
    if (r.ok) setChanging(false);
  });
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-caption text-ink-3">
      {vote && !changing ? (
        <>
          <span>{vote === "GOOD" ? "You said it helped." : "You said it didn't help."}</span>
          <Button size="sm" variant="ghost" aria-label={`Change your answer about ticket #${number}`} onClick={() => setChanging(true)}>Change</Button>
        </>
      ) : (
        <>
          <span>Did this help?</span>
          <Button size="sm" variant="secondary" disabled={pending} aria-label={`Yes, ticket #${number} helped`} onClick={good}>Yes</Button>
          <Button size="sm" variant="secondary" disabled={pending} aria-label={`No, ticket #${number} didn't help`} onClick={() => setAsking(true)}>No</Button>
        </>
      )}
      <BadDialog about="TICKET" id={ticketId} open={asking} onClose={() => setAsking(false)} onSent={() => { setAsking(false); setChanging(false); }} />
    </div>
  );
}
