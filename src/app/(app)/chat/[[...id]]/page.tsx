import { Suspense } from "react";
import { notFound } from "next/navigation";
import { requirePage } from "@/lib/auth/current-user";
import { getConversation, listConversations, toChatItems, type ChatItem } from "@/lib/chat/conversations";
import { openFix } from "@/lib/fixes";
import { NoAccess } from "../../page-shell";
import { ChatPanel } from "../chat-panel";
import { ConversationList } from "../conversation-list";

type Props = { params: Promise<{ id?: string[] }> };

export default function ChatPage({ params }: Props) {
  return (
    <Suspense fallback={<p className="p-6 text-small text-ink-3">Loading chat…</p>}>
      <ChatContent params={params} />
    </Suspense>
  );
}

async function ChatContent({ params }: Props) {
  const { user, allowed } = await requirePage("chat");
  if (!allowed) return <div className="p-6"><NoAccess page="Chat" role={user.role} /></div>;

  const conversationId = (await params).id?.[0];
  let items: ChatItem[] = [];
  if (conversationId) {
    // Only the signed-in person's own conversation; anyone else's id is a 404.
    const convo = await getConversation(user, conversationId);
    if (!convo) notFound();
    items = toChatItems(convo.messages);
  }
  const [conversations, fix] = await Promise.all([listConversations(user), conversationId ? openFix({ user, conversationId }) : null]);

  return (
    <div className="flex min-h-0 flex-1 md:h-dvh md:flex-none">
      <ConversationList
        currentId={conversationId}
        conversations={conversations.map((c) => ({ id: c.id, title: c.title ?? "New chat", updatedAt: c.updatedAt.toISOString() }))}
      />
      <ChatPanel
        key={conversationId ?? "new"}
        conversationId={conversationId}
        initialItems={items}
        initialFix={fix}
        firstName={user.name.split(" ")[0]}
        role={user.role}
      />
    </div>
  );
}
