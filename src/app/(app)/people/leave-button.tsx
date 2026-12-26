"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Dialog, DialogClose, toast } from "@/components";
import { offboardEmployee, previewLeave, type Preview } from "./actions";
import { PreviewBox } from "./preview";

/** Offboards someone, or cancels the plan for someone who hasn't started (`coming`). */
export function LeaveButton({ employeeId, name, coming = false }: { employeeId: string; name: string; coming?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, start] = useTransition();

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) { setPreview(null); start(async () => setPreview(await previewLeave({ employeeId }))); }
      }}
      trigger={<Button variant="danger">{coming ? `${name} isn't joining` : `Offboard ${name}`}</Button>}
      title={coming ? `Cancel ${name}'s start?` : `Offboard ${name}?`}
      description={coming ? "Their record stays, so you can plan a new start later." : "This takes effect at once and can't be undone from here."}
      size="md"
      footer={
        <>
          <DialogClose render={<Button variant="ghost">{coming ? "Keep" : "Cancel"}</Button>} />
          <Button
            variant="danger"
            disabled={pending || !preview || preview.errors.length > 0}
            onClick={() =>
              start(async () => {
                const r = await offboardEmployee({ employeeId });
                toast(r.ok ? coming ? `${name} isn't joining any more` : `${name} has been offboarded` : r.message, { tone: r.ok ? "success" : "danger" });
                if (r.ok) { setOpen(false); router.refresh(); }
              })
            }
          >
            {coming ? "Cancel the start" : "Offboard"}
          </Button>
        </>
      }
    >
      {preview ? <PreviewBox preview={preview} /> : <p className="m-0 text-small text-ink-3">Working out what changes…</p>}
    </Dialog>
  );
}
