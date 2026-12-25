"use client";

import { useTransition } from "react";
import { toast } from "@/components";
import type { Result } from "@/lib/change";

/** Runs a server action, says how it went, and tells you if it worked. */
export function useRun() {
  const [pending, start] = useTransition();
  const run = (act: () => Promise<Result>, after?: () => void) =>
    start(async () => {
      const r = await act();
      toast(r.message, { tone: r.ok ? "success" : "danger" });
      if (r.ok) after?.();
    });
  return { pending, run };
}
