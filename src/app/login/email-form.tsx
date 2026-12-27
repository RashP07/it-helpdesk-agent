"use client";

import { useActionState, useState } from "react";
import { EnvelopeSimpleIcon } from "@phosphor-icons/react";
import { Button, Callout, Field, Input } from "@/components";
import { askForCode, type CodeForm } from "@/lib/auth/actions";
import { REASONS } from "@/lib/auth/reasons";

/** `email`: an invited person's own address. It's already known, so there's nothing to type. */
export function EmailForm({ email, children }: { email?: string; children: React.ReactNode }) {
  const [state, action, pending] = useActionState<CodeForm, FormData>(askForCode, {});
  const [typed, setTyped] = useState(""); // kept here, so a mistake doesn't empty the field
  const typing = state.error === "bad_email" ? REASONS[state.error] : undefined;
  return (
    <form action={action} noValidate className="flex flex-col gap-4">
      {children}
      {state.error && !typing && <Callout tone="danger" title="That didn't work">{REASONS[state.error]}</Callout>}
      {!email && (
        <Field label="Work email" error={typing}>
          <Input name="email" type="email" value={typed} onChange={(e) => setTyped(e.target.value)} inputMode="email" autoComplete="email" placeholder="you@company.com" maxLength={200} />
        </Field>
      )}
      <Button type="submit" variant="primary" icon={<EnvelopeSimpleIcon />} disabled={pending} className="w-full">{pending ? "Sending…" : "Send me a code"}</Button>
    </form>
  );
}
