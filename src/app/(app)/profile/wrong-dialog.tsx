"use client";

import { useState, useTransition } from "react";
import { FlagIcon } from "@phosphor-icons/react";
import { Button, Callout, ChoiceList, Dialog, DialogClose, Field, RadioChoice, RadioGroup, Textarea, toast } from "@/components";
import { WRONG, WRONG_MAX, type WrongAbout } from "@/lib/profile-reasons";
import { sendReport } from "./actions";

/** Tells IT what's wrong. Nothing on the page changes until IT has checked it. */
export function WrongDialog() {
  const [open, setOpen] = useState(false);
  const [about, setAbout] = useState("");
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const send = () => start(async () => {
    const r = await sendReport({ about: about as WrongAbout, text });
    if (!r.ok) return setProblem(r.message);
    toast(r.message, { tone: "success" });
    setOpen(false); setAbout(""); setText(""); setProblem(null);
  });

  return (
    <>
      <Button variant="secondary" size="sm" icon={<FlagIcon />} onClick={() => setOpen(true)}>Something is wrong</Button>
      <Dialog
        open={open}
        onOpenChange={(o) => { setOpen(o); if (!o) setProblem(null); }}
        title="What is wrong?"
        description="This opens a ticket. IT checks it and corrects it for you."
        size="sm"
        footer={
          <>
            <DialogClose render={<Button variant="ghost">Cancel</Button>} />
            <Button variant="primary" loading={pending} disabled={pending || !about || text.trim().length < 5} onClick={send}>Send to IT</Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <ChoiceList legend="Choose one">
            <RadioGroup value={about} onValueChange={(v) => setAbout(String(v))}>
              {Object.entries(WRONG).map(([value, w]) => <RadioChoice key={value} value={value} label={w.label} />)}
            </RadioGroup>
          </ChoiceList>
          <Field label="What should it say?" hint="Don't write passwords here.">
            <Textarea value={text} onValueChange={setText} maxLength={WRONG_MAX} rows={3} />
          </Field>
          {problem && <Callout tone="danger" title="Not sent" role="alert">{problem}</Callout>}
        </div>
      </Dialog>
    </>
  );
}
