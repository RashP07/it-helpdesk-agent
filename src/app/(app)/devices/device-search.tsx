"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { Input, Seg } from "@/components";

export function DeviceSearch({ initial, free }: { initial: string; free: boolean }) {
  const router = useRouter();
  const [q, setQ] = useState(initial);
  const go = (onlyFree: boolean) => router.replace(`/devices?${new URLSearchParams({ ...(q.trim() && { q: q.trim() }), ...(onlyFree && { free: "1" }) })}`);
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); go(free); }}>
      <Input className="max-w-80 flex-1" aria-label="Search devices" placeholder="Search by serial, model or person" lead={<MagnifyingGlassIcon />} value={q} onChange={(e) => setQ(e.target.value)} />
      <Seg aria-label="Show" value={free ? "free" : "all"} onValueChange={(v) => go(v === "free")} options={[{ value: "all", label: "All" }, { value: "free", label: "With nobody" }]} />
    </form>
  );
}
