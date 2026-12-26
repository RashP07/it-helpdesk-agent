"use client";

import { Button } from "@/components";
import { useRun } from "../use-run";
import { checkNow } from "./actions";

export function CheckNow() {
  const { pending, run } = useRun();
  return <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(checkNow)}>{pending ? "Checking…" : "Check now"}</Button>;
}
