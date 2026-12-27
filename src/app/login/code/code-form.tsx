"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, CheckboxChoice, OTPField, toast } from "@/components";
import { enterCode, sendAnotherCode, type CodeForm as State } from "@/lib/auth/actions";
import { STAY_DAYS } from "@/lib/auth/cookie";
import { REASONS } from "@/lib/auth/reasons";

export function CodeForm({ wait }: { wait: number }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState<State, FormData>(enterCode, {});
  const [code, setCode] = useState("");
  const [stay, setStay] = useState(false);
  const [left, setLeft] = useState(wait);
  const [sending, send] = useTransition();
  const waiting = left > 0;

  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
    return () => clearInterval(t);
  }, [waiting]);

  useEffect(() => form.current?.querySelector<HTMLInputElement>("input:not([type=hidden])")?.focus(), []);

  const again = () =>
    send(async () => {
      const r = await sendAnotherCode();
      if (r.error) return void toast(REASONS[r.error], { tone: "danger" });
      toast("We sent a new code. The old one no longer works.", { tone: "success" });
      router.refresh();
    });

  return (
    <form ref={form} action={action} className="flex flex-col gap-4">
      <OTPField label="Code" value={code} onValueChange={setCode} error={state.error && !pending ? REASONS[state.error] : undefined} />
      <input type="hidden" name="code" value={code} />
      <CheckboxChoice name="stay" checked={stay} onCheckedChange={(v) => setStay(v === true)} label={`Keep me signed in for ${STAY_DAYS} days`} description="Not on a shared computer. Admins sign in every working day." />
      <Button type="submit" variant="primary" disabled={pending || code.length < 6} className="w-full">{pending ? "Checking…" : "Sign in"}</Button>
      <Button type="button" variant="ghost" disabled={waiting || sending} onClick={again}>{waiting ? `Send a new code in ${left} s` : "Send a new code"}</Button>
    </form>
  );
}
