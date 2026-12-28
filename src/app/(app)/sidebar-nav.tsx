"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BookOpenTextIcon, ChartBarIcon, ChatCircleDotsIcon, CheckSquareOffsetIcon, GearIcon, HouseIcon, LaptopIcon, ListMagnifyingGlassIcon, ThumbsUpIcon, TicketIcon, TrayIcon, UserIcon, UsersThreeIcon } from "@phosphor-icons/react";
import { NavGroup, NavItem } from "@/components";
import type { MenuCounts } from "@/lib/menu-counts";
import type { PageId } from "@/lib/permissions";

const ICONS: Record<PageId, React.ReactNode> = {
  home: <HouseIcon />,
  chat: <ChatCircleDotsIcon />,
  requests: <TrayIcon />,
  profile: <UserIcon />,
  approvals: <CheckSquareOffsetIcon />,
  tickets: <TicketIcon />,
  feedback: <ThumbsUpIcon />,
  analytics: <ChartBarIcon />,
  people: <UsersThreeIcon />,
  devices: <LaptopIcon />,
  articles: <BookOpenTextIcon />,
  audit: <ListMagnifyingGlassIcon />,
  settings: <GearIcon />,
};

type Item = { id: PageId; label: string; href: string; count?: number };
const SAID: Partial<Record<PageId, string>> = { approvals: "waiting for you", tickets: "to do", feedback: "to do" };

/**
 * The menu stays on screen while the pages change, so it asks for the numbers again: on each page, when someone comes
 * back to this tab, and once a minute while it's in front. Numbers that came with the page itself are always newer.
 */
function useCounts(items: Item[], pathname: string) {
  const [asked, setAsked] = useState<{ on: Item[]; counts: MenuCounts } | null>(null);
  useEffect(() => {
    let over = false;
    const ask = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const r = await fetch("/api/counts");
        if (r.ok && !over) setAsked({ on: items, counts: await r.json() });
      } catch {
        // Offline: the old numbers stay until the next try.
      }
    };
    void ask();
    const timer = setInterval(ask, 60_000);
    document.addEventListener("visibilitychange", ask);
    return () => { over = true; clearInterval(timer); document.removeEventListener("visibilitychange", ask); };
  }, [items, pathname]);
  return (item: Item) => (asked?.on === items ? asked.counts[item.id] : item.count) ?? 0;
}

export function SidebarNav({ items }: { items: Item[] }) {
  const pathname = usePathname();
  const countOf = useCounts(items, pathname);
  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5">
      <NavGroup>
        {items.map((item) => (
          <NavItem
            key={item.id}
            icon={ICONS[item.id]}
            current={pathname.startsWith(item.href)}
            render={<Link href={item.href} />}
            meta={countOf(item) ? <span aria-label={`${countOf(item)} ${SAID[item.id] ?? "new"}`}>{countOf(item)}</span> : undefined}
          >
            {item.label}
          </NavItem>
        ))}
      </NavGroup>
    </nav>
  );
}
