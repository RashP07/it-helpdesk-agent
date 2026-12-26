"use client";

import { useState, useTransition } from "react";
import { Button, Callout, ChoiceList, Dialog, DialogClose, Field, RadioChoice, RadioGroup, Textarea, toast } from "@/components";
import { MAX_COMMENT, REASONS, type About } from "@/lib/feedback-reasons";
import { sendFeedback } from "./actions";

type Props = { about: About; id: string; open: boolean; onClose: () => void; onSent: () => void };

/** What went wrong? Says who will see it before anything is sent. Closing it sends nothing. */
export function BadDialog({ about, id, open, onClose, onSent }: Props) {
  const [reason, setReason] = useState("");
  const [comment, setComment] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ready = !!reason && (reason !== "OTHER" || comment.trim().length >= 3);

  const send = () => start(async () => {
    const r = await sendFeedback({ about, id, vote: "BAD", reason, comment });
    if (!r.ok) return setProblem(r.message);
    toast(r.message, { tone: "success" });
    setReason(""); setComment(""); setProblem(null);
    onSent();
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => { if (!o) { setProblem(null); onClose(); } }}
      title="What went wrong?"
      description={about === "ANSWER"
        ? "The IT team will see this question, this answer and your name. They won't see the rest of the chat."
        : "The IT team will see this with your name."}
      size="sm"
      footer={
        <>
          <DialogClose render={<Button variant="ghost">Cancel</Button>} />
          <Button variant="primary" loading={pending} disabled={pending || !ready} onClick={send}>Send to IT</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <ChoiceList legend="Choose one">
          <RadioGroup value={reason} onValueChange={(v) => setReason(String(v))}>
            {Object.entries(REASONS[about]).map(([value, text]) => <RadioChoice key={value} value={value} label={text} />)}
          </RadioGroup>
        </ChoiceList>
        <Field label={reason === "OTHER" ? "What happened?" : "Anything else? (optional)"} hint="Don't write passwords here.">
          <Textarea value={comment} onValueChange={setComment} maxLength={MAX_COMMENT} rows={2} />
        </Field>
        {problem && <Callout tone="danger" title="Not sent" role="alert">{problem}</Callout>}
      </div>
    </Dialog>
  );
}
