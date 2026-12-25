"use client";

import { Button } from "@/components";
import type { StepId } from "@/lib/setup";
import { skipOneStep } from "../articles/actions";
import { useRun } from "../use-run";

export function SkipButton({ step, title, skipped }: { step: StepId; title: string; skipped: boolean }) {
  const { pending, run } = useRun();
  return <Button size="sm" variant="ghost" disabled={pending} aria-label={`${skipped ? "Undo skipping" : "Skip"}: ${title}`} onClick={() => run(() => skipOneStep({ step, skip: !skipped }))}>{skipped ? "Undo" : "Skip"}</Button>;
}
