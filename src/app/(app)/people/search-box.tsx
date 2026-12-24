"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { Input, Seg } from "@/components";

export function SearchBox({ initial, showLeft }: { initial: string; showLeft: boolean }) {
  const router = useRouter();
  const [q, setQ] = useState(initial);
  const go = (query: string, left: boolean) => {
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (left) params.set("left", "1");
    router.replace(`/people${params.size ? `?${params}` : ""}`);
  };
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); go(q, showLeft); }}>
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
        value={showLeft ? "left" : "active"}
        onValueChange={(v) => go(q, v === "left")}
        options={[{ value: "active", label: "Active" }, { value: "left", label: "Left" }]}
      />
    </form>
  );
}
