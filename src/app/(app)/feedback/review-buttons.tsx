"use client";

import { useState, useTransition } from "react";
import { Button, Dialog, DialogClose, Field, Textarea, toast } from "@/components";
import type { ReviewOutcome } from "@/lib/feedback";
import { MAX_COMMENT } from "@/lib/feedback-reasons";
import { finishReview } from "./actions";

const TEXT: Record<ReviewOutcome, { title: string; says: (who: string) => string; button: string }> = {
  FIXED: { title: "Mark as fixed?", says: (who) => `Do this after you've changed or added the help article. ${who} is told they can ask again.`, button: "Mark as fixed" },
  REOPENED: { title: "Open the ticket again?", says: (who) => `It goes back to the to-do list with a new time limit, and ${who} is told.`, button: "Open again" },
  NO_CHANGE: { title: "Nothing to change?", says: (who) => `It leaves this list. ${who} only hears about it if you write a reply.`, button: "Mark as read" },
};

export function ReviewButtons({ id, seen, ticket, who }: { id: string; seen: string; ticket: boolean; who: string }) {
  const [asking, setAsking] = useState<ReviewOutcome | null>(null);
  const [reply, setReply] = useState("");
  const [pending, start] = useTransition();
  const main: ReviewOutcome = ticket ? "REOPENED" : "FIXED";
  const t = TEXT[asking ?? main];

  const send = () => start(async () => {
    const r = await finishReview({ id, seen, outcome: asking!, reply });
    toast(r.message, { tone: r.ok ? "success" : "danger" });
    if (r.ok) setAsking(null);
  });

  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="primary" onClick={() => setAsking(main)}>{TEXT[main].button}</Button>
      <Button size="sm" variant="ghost" onClick={() => setAsking("NO_CHANGE")}>Nothing to change</Button>
      <Dialog
        open={asking !== null}
        onOpenChange={(o) => { if (!o) setAsking(null); }}
        title={t.title}
        description={t.says(who)}
        size="sm"
        footer={
          <>
            <DialogClose render={<Button variant="ghost">Cancel</Button>} />
            <Button variant="primary" loading={pending} disabled={pending} onClick={send}>{t.button}</Button>
          </>
        }
      >
        <Field label={`Reply to ${who} (optional)`}>
          <Textarea value={reply} onValueChange={setReply} maxLength={MAX_COMMENT} rows={2} />
        </Field>
      </Dialog>
    </div>
  );
}
