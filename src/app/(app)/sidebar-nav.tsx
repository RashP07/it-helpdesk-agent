"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChatCircleDotsIcon, CheckSquareOffsetIcon, GearIcon, ListMagnifyingGlassIcon, TicketIcon, TrayIcon, UsersThreeIcon } from "@phosphor-icons/react";
import { NavGroup, NavItem } from "@/components";
import type { PageId } from "@/lib/permissions";

const ICONS: Record<PageId, React.ReactNode> = {
  chat: <ChatCircleDotsIcon />,
  requests: <TrayIcon />,
  approvals: <CheckSquareOffsetIcon />,
  tickets: <TicketIcon />,
  people: <UsersThreeIcon />,
  audit: <ListMagnifyingGlassIcon />,
  settings: <GearIcon />,
};

export function SidebarNav({ items }: { items: { id: PageId; label: string; href: string; count?: number }[] }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5">
      <NavGroup>
        {items.map((item) => (
          <NavItem
            key={item.id}
            icon={ICONS[item.id]}
            current={pathname.startsWith(item.href)}
            render={<Link href={item.href} />}
            meta={item.count ? <span aria-label={`${item.count} ${item.id === "tickets" ? "to do" : "new"}`}>{item.count}</span> : undefined}
          >
            {item.label}
          </NavItem>
        ))}
      </NavGroup>
    </nav>
  );
}
