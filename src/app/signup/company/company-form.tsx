"use client";

import { useActionState, useState, useSyncExternalStore } from "react";
import { Button, Callout, CheckboxChoice, Combobox, Field, Input } from "@/components";
import { startCompany, type CompanyForm as State } from "@/lib/auth/actions";
import { modernZone, zoneOptions } from "@/lib/days";

const never = () => () => {};
/** Where this computer is. The server can't know, so it says UTC until the page is in the browser. */
const useMyZone = () => useSyncExternalStore(never, () => modernZone(Intl.DateTimeFormat().resolvedOptions().timeZone), () => "UTC");

export function CompanyForm({ email, name, colleague }: { email: string; name: string; colleague: boolean }) {
  const [state, action, pending] = useActionState<State, FormData>(startCompany, { errors: {} });
  // Kept here so a mistake in one field doesn't empty the others.
  const [v, setV] = useState({ company: "", name, title: "", office: "" });
  const mine = useMyZone();
  const [chosen, setChosen] = useState<string | null>(null);
  const zone = chosen ?? mine;
  const [zones] = useState(() => zoneOptions());
  const field = (key: keyof typeof v, label: string, placeholder: string, autoComplete = "off") => (
    <Field label={label} error={v[key].trim().length < 2 ? state.errors[key] : undefined}>
      <Input name={key} value={v[key]} onChange={(e) => setV({ ...v, [key]: e.target.value })} placeholder={placeholder} autoComplete={autoComplete} maxLength={80} />
    </Field>
  );
  return (
    <form action={action} noValidate className="flex flex-col gap-4">
      {state.message && <Callout tone="danger" title="That didn't work">{state.message}</Callout>}
      {field("company", "Company name", "Northwind Ltd", "organization")}
      {field("name", "Your full name", "Asha Rao", "name")}
      {field("title", "Your job title", "Head of IT", "organization-title")}
      {field("office", "Main office", "Mumbai")}
      <Combobox label="Time zone" hint="Taken from this computer. Decides when a day starts and ends, and when IT is at work." placeholder="Search, for example Kolkata" emptyText="Nothing matches. Try the nearest big city." options={zones} value={zone} onValueChange={(z) => z && setChosen(z)} />
      <input type="hidden" name="timeZone" value={zone} />
      {colleague && (
        <Callout tone="warning" title="Your organisation may already be here">
          Someone with an email from the same company has already set it up. If that&apos;s yours, ask your IT team to add you to their list of people instead: a second company starts empty and stays separate.
        </Callout>
      )}
      {colleague && <CheckboxChoice name="anyway" label="Create a separate company anyway" />}
      <p className="m-0 text-small text-ink-2">You&apos;ll sign in as {email}, as company admin and IT admin.</p>
      <Button type="submit" variant="primary" disabled={pending}>Create company</Button>
    </form>
  );
}
