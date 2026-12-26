"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { Input, Seg } from "@/components";

export type Show = "active" | "coming" | "left";

export function SearchBox({ initial, show }: { initial: string; show: Show }) {
  const router = useRouter();
  const [q, setQ] = useState(initial);
  const go = (query: string, show: Show) => {
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (show !== "active") params.set("show", show);
    router.replace(`/people${params.size ? `?${params}` : ""}`);
  };
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); go(q, show); }}>
      <Input
        className="max-w-80 flex-1"
        aria-label="Search people"
        placeholder="Search by name, email or title"
        lead={<MagnifyingGlassIcon />}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <Seg
        aria-label="Show"
        value={show}
        onValueChange={(v) => go(q, v)}
        options={[{ value: "active", label: "Active" }, { value: "coming", label: "Starting later" }, { value: "left", label: "Left" }]}
      />
    </form>
  );
}
