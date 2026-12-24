"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { ChatCircleIcon, PlusIcon } from "@phosphor-icons/react";
import { LinkButton, NavGroup, NavItem } from "@/components";

type Item = { id: string; title: string; updatedAt: string };

function when(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { day: "numeric", month: "short" });
}

const noSubscribe = () => () => {};

/** Formats in the browser only: the server doesn't know the person's time zone or locale (avoids a hydration mismatch). */
function LocalTime({ iso }: { iso: string }) {
  const text = useSyncExternalStore(noSubscribe, () => when(iso), () => "");
  return <time dateTime={iso}>{text}</time>;
}

/** The person's past chats. Hidden on small screens, where "New chat" sits above the messages instead. */
export function ConversationList({ conversations, currentId }: { conversations: Item[]; currentId?: string }) {
  return (
    <aside className="hidden w-64 shrink-0 flex-col gap-3 border-r border-line p-3 md:flex">
      <LinkButton variant="secondary" icon={<PlusIcon />} render={<Link href="/chat" />} className="w-full justify-start">
        New chat
      </LinkButton>
      <div className="px-2 text-caption text-ink-3">Your chats</div>
      {conversations.length === 0 ? (
        <p className="px-2 text-small text-ink-3">No chats yet.</p>
      ) : (
        <nav aria-label="Your chats" className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
          <NavGroup>
            {conversations.map((c) => (
              <NavItem
                key={c.id}
                icon={<ChatCircleIcon />}
                current={c.id === currentId}
                meta={<LocalTime iso={c.updatedAt} />}
                render={<Link href={`/chat/${c.id}`} />}
              >
                {c.title}
              </NavItem>
            ))}
          </NavGroup>
        </nav>
      )}
    </aside>
  );
}
