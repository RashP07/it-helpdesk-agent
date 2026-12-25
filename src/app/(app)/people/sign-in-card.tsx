"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LinkSimpleIcon } from "@phosphor-icons/react";
import { Button, Callout, CopyButton, Dialog, DialogClose, Field, Input, toast } from "@/components";
import { invitePerson, resetPersonSignIn } from "./actions";

export type SignInState = { kind: "connected"; email: string; via: string } | { kind: "invited"; until: string } | { kind: "none" };

export function SignInCard({ employeeId, name, state, canReset }: { employeeId: string; name: string; state: SignInState; canReset: boolean }) {
  const router = useRouter();
  const first = name.split(" ")[0];
  const [link, setLink] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();

  const invite = () =>
    start(async () => {
      const r = await invitePerson({ employeeId });
      if (!r.ok || !r.token) return void toast(r.message, { tone: "danger" });
      setLink(`${window.location.origin}/invite/${r.token}`);
      router.refresh();
    });

  if (state.kind === "connected") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 text-small text-ink-2">{first} signs in with {state.via} ({state.email}).</p>
        {canReset && (
          <Dialog
            open={open}
            onOpenChange={setOpen}
            trigger={<Button variant="secondary">Reset sign-in</Button>}
            title={`Reset ${first}'s sign-in?`}
            description={`${first} is signed out everywhere at once, and can only come back with a new invite link. Use this if they lost or changed their account.`}
            footer={
              <>
                <DialogClose render={<Button variant="ghost">Cancel</Button>} />
                <Button variant="danger" disabled={pending} onClick={() => start(async () => {
                  const r = await resetPersonSignIn({ employeeId });
                  toast(r.message, { tone: r.ok ? "success" : "danger" });
                  if (r.ok) { setOpen(false); router.refresh(); }
                })}>Reset sign-in</Button>
              </>
            }
          >
            <p className="m-0 text-small text-ink-2">Their apps, tickets and chats stay as they are.</p>
          </Dialog>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {link ? (
        <Callout tone="success" title={`Send this link to ${first}`}>
          <div className="flex flex-col gap-2">
            <span>It works once, for 7 days, and only with their own email. You won&apos;t see it again after you leave this page.</span>
            <div className="flex items-end gap-2">
              <Field label="Invite link"><Input readOnly value={link} onFocus={(e) => e.currentTarget.select()} /></Field>
              <CopyButton label="Copy invite link" text={() => link} />
            </div>
          </div>
        </Callout>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="m-0 text-small text-ink-2">
            {state.kind === "invited" ? `${first} was invited. The link works until ${state.until}. A new link replaces it.` : `${first} can't sign in yet. Make a link and send it to them.`}
          </p>
          <Button variant="secondary" icon={<LinkSimpleIcon />} disabled={pending} onClick={invite}>
            {state.kind === "invited" ? "Make a new link" : "Make an invite link"}
          </Button>
        </div>
      )}
    </div>
  );
}
