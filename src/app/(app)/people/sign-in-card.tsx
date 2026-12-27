"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LinkSimpleIcon } from "@phosphor-icons/react";
import { Button, Callout, CopyButton, Dialog, DialogClose, Field, Input, toast } from "@/components";
import { invitePerson, resetPersonSignIn } from "./actions";

export type SignInState = { kind: "connected"; email: string; via: string | null } | { kind: "invited"; until: string } | { kind: "none" };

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
        <p className="m-0 text-small text-ink-2">{first} signs in with {state.via ? `${state.via} (${state.email})` : `a code sent to ${state.email}`}.</p>
        {canReset && (
          <Dialog
            open={open}
            onOpenChange={setOpen}
            trigger={<Button variant="secondary">Sign out everywhere</Button>}
            title={`Sign ${first} out everywhere?`}
            description={`Use this if ${first} lost a laptop or left one open. It ends every open session at once. To come back they need a new code from their email.`}
            footer={
              <>
                <DialogClose render={<Button variant="ghost">Cancel</Button>} />
                <Button variant="danger" disabled={pending} onClick={() => start(async () => {
                  const r = await resetPersonSignIn({ employeeId });
                  toast(r.message, { tone: r.ok ? "success" : "danger" });
                  if (r.ok) { setOpen(false); router.refresh(); }
                })}>Sign out everywhere</Button>
              </>
            }
          >
            <p className="m-0 text-small text-ink-2">Their apps, tickets and chats stay as they are. If someone else can read their email, change the email on this page too, or that person can still get in.</p>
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
            <span>It works once, for 7 days. They also need a code from their own email. You won&apos;t see the link again after you leave this page.</span>
            <div className="flex items-end gap-2">
              <Field label="Invite link"><Input readOnly value={link} onFocus={(e) => e.currentTarget.select()} /></Field>
              <CopyButton label="Copy invite link" text={() => link} />
            </div>
          </div>
        </Callout>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="m-0 text-small text-ink-2">
            {state.kind === "invited" ? `${first} was invited. The link works until ${state.until}. A new link replaces it.` : `${first} hasn't signed in yet. They can do it any time with their work email, without a link. A link tells them where to go.`}
          </p>
          <Button variant="secondary" icon={<LinkSimpleIcon />} disabled={pending} onClick={invite}>
            {state.kind === "invited" ? "Make a new link" : "Make an invite link"}
          </Button>
        </div>
      )}
    </div>
  );
}
