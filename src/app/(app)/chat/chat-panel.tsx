"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PlusIcon } from "@phosphor-icons/react";
import { Badge, Button, Callout, LinkButton, Checks, Composer, Messages, MsgActions, MsgAgent, MsgUser, Trace, toast } from "@/components";
import type { ChatItem, SavedStep } from "@/lib/chat/conversations";
import type { ChatEvent, CheckAnswered } from "@/app/api/chat/route";
import type { Role } from "@/lib/domain";
import { BUTTON_WORDS, type Answer, type FixView } from "@/lib/fix-words";
import { sendFeedback } from "../feedback/actions";
import { BadDialog } from "../feedback/bad-dialog";
import { actionBadge, stepLabel } from "./labels";

type AgentItem = Extract<ChatItem, { role: "agent" }> & { live?: boolean; error?: string; savedId?: string };
type Item = Extract<ChatItem, { role: "user" }> | AgentItem;

const SUGGESTIONS: Record<Role, string[]> = {
  EMPLOYEE: ["My VPN keeps dropping", "Which apps do I have?", "Which apps can I ask for?", "Is my laptop under warranty?", "I lost my phone and can't do MFA"],
  MANAGER: ["Do I have any requests to approve?", "Which apps do I have?", "Show my open tickets", "Is my laptop under warranty?"],
  IT_ADMIN: ["Do I have any requests to approve?", "Which apps do I have?", "Show my open tickets", "Is my laptop under warranty?"],
};

let localId = 0;
const nextId = () => `local-${++localId}`;

export function ChatPanel({
  conversationId,
  initialItems,
  initialFix,
  firstName,
  role,
}: {
  conversationId?: string;
  initialItems: ChatItem[];
  initialFix: FixView | null;
  firstName: string;
  role: Role;
}) {
  const router = useRouter();
  const [items, setItems] = useState<Item[]>(initialItems);
  const [busy, setBusy] = useState(false);
  const [fix, setFix] = useState(initialFix);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // Keep the newest message in view, and the buttons that appear under it.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [items, busy, fix]);

  function updateAgent(id: string, change: (a: AgentItem) => AgentItem) {
    setItems((all) => all.map((i) => (i.id === id && i.role === "agent" ? change(i) : i)));
  }

  async function send(text: string) {
    if (busy) return;
    const agentId = nextId();
    setItems((all) => [
      ...all,
      { id: nextId(), role: "user", text },
      { id: agentId, role: "agent", text: "", steps: [], live: true, savedId: "" },
    ]);
    setBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let newConversationId: string | undefined;
    // A new chat moves to its own address when the turn ends, which reloads this list from the database.
    // Anything that went wrong is said again in a toast, so it isn't lost in the move.
    let problem: string | undefined;
    const goToNewChat = () => {
      if (conversationId || !newConversationId) return false;
      if (problem) toast(problem, { tone: "danger" });
      router.replace(`/chat/${newConversationId}`);
      return true;
    };

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, message: text }),
        signal: controller.signal,
      });
      if (res.status === 401) return router.push("/login");
      if (!res.ok || !res.body) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(err?.error ?? "Something went wrong.");
      }

      // One JSON event per line.
      let gotAnswer = false;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          let e: ChatEvent;
          try {
            e = JSON.parse(line) as ChatEvent;
          } catch {
            continue; // a damaged line: skip it rather than lose the rest of the answer
          }
          if (e.type === "conversation") newConversationId = e.id;
          if (e.type === "step") updateAgent(agentId, (a) => ({ ...a, steps: [...a.steps, e.step] }));
          if (e.type === "reply") { gotAnswer = true; updateAgent(agentId, (a) => ({ ...a, text: e.text, live: false })); }
          if (e.type === "fix") setFix(e.fix);
          if (e.type === "saved") updateAgent(agentId, (a) => ({ ...a, savedId: e.id }));
          if (e.type === "error") { gotAnswer = true; problem = e.message; updateAgent(agentId, (a) => ({ ...a, error: e.message, live: false })); }
          // A toast, because a new chat moves to its own address when the reply ends (which resets this list).
          if (e.type === "limit") {
            toast(e.remaining === 0 ? "That was your last message for this hour." : `You can send ${e.remaining} more message${e.remaining === 1 ? "" : "s"} this hour.`, { tone: "warning" });
          }
        }
      }
      // The stream ended without an answer or an error: the connection dropped.
      if (!gotAnswer) {
        problem = "The connection was lost before the answer finished. Anything listed above did happen.";
        updateAgent(agentId, (a) => ({ ...a, live: false, error: problem }));
      }
      // A new chat now has an address and a place in the list; an existing one moves to the top.
      if (!goToNewChat()) router.refresh();
    } catch (err) {
      const stopped = controller.signal.aborted;
      problem = stopped ? "Stopped. Anything the assistant had already done still happened." : (err as Error).message;
      updateAgent(agentId, (a) => ({ ...a, live: false, error: problem }));
      // The server may already have started the chat: keep using it, so the next message doesn't start another.
      if (!goToNewChat()) router.refresh();
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }

  /** A button under a check. It uses no AI, so it's quick and doesn't count towards the hourly limit. */
  async function press(answer: Answer) {
    if (busy || !fix || !conversationId) return;
    const userId = nextId(), agentId = nextId();
    setItems((all) => [...all, { id: userId, role: "user", text: BUTTON_WORDS[answer] }, { id: agentId, role: "agent", text: "", steps: [], live: true, savedId: "" }]);
    setBusy(true);
    try {
      const res = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId, check: fix.check, answer }) });
      if (res.status === 401) return router.push("/login");
      const r = (await res.json().catch(() => null)) as (CheckAnswered & { error?: string }) | null;
      if (!res.ok || !r) throw new Error(r?.error ?? "Something went wrong.");
      updateAgent(agentId, (a) => ({ ...a, live: false, text: r.reply, steps: r.step ? [r.step] : [], savedId: r.savedId ?? "" }));
      setFix(r.fix);
      router.refresh();
    } catch (err) {
      // Nothing is known to be saved: take the two lines away again, so the buttons are back where they were.
      setItems((all) => all.filter((i) => i.id !== userId && i.id !== agentId));
      toast(err instanceof TypeError ? "The connection was lost. Try again." : (err as Error).message, { tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  const lastItem = items.at(-1);
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2 md:hidden">
        <span className="text-small text-ink-3">Chat</span>
        <LinkButton variant="ghost" size="sm" icon={<PlusIcon />} render={<Link href="/chat" />}>New chat</LinkButton>
      </div>

      <div className="relative min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 md:px-6">
          {items.length === 0 ? (
            <EmptyState firstName={firstName} suggestions={SUGGESTIONS[role]} onPick={send} />
          ) : (
            <Messages>
              {items.map((item, i) =>
                item.role === "user" ? (
                  <UserMessage key={item.id} text={item.text} unanswered={!busy && items[i + 1]?.role !== "agent"} />
                ) : (
                  <AgentMessage key={item.id} item={item} />
                ),
              )}
            </Messages>
          )}
          {fix && !busy && lastItem?.role === "agent" && !lastItem.error && <CheckButtons fix={fix} text={lastItem.text} onPress={press} />}
          <div ref={bottomRef} />
        </div>
      </div>

      <div className="border-t border-line bg-page px-4 py-3 md:px-6">
        <div className="mx-auto w-full max-w-3xl">
          <Composer
            onSend={send}
            busy={busy}
            onStop={() => abortRef.current?.abort()}
            placeholder="Ask an IT question or make a request"
          />
          <p className="mt-1.5 text-caption text-ink-3">
            The assistant can only act for you, and company policy is checked in code on every action.
          </p>
        </div>
      </div>
    </section>
  );
}

/** A message with no saved answer (it failed, was stopped or the connection dropped) says so, even after a reload. */
function UserMessage({ text, unanswered }: { text: string; unanswered: boolean }) {
  return (
    <>
      <MsgUser>{text}</MsgUser>
      {unanswered && (
        <MsgAgent>
          <p className="m-0 text-small text-ink-3">No answer was saved for this message. You can send it again.</p>
        </MsgAgent>
      )}
    </>
  );
}

/** How the check went. Typing it works too. */
function CheckButtons({ fix, text, onPress }: { fix: FixView; text: string; onPress: (a: Answer) => void }) {
  const over = fix.check > fix.of;
  const asked = /(Did that fix it|Shall I send it to IT)\?/.test(text); // not when they've asked about something else since
  const button = (a: Answer, variant: "secondary" | "ghost" = "secondary") => <Button key={a} size="sm" variant={variant} onClick={() => onPress(a)}>{BUTTON_WORDS[a]}</Button>;
  return (
    <div role="group" aria-label={over ? "Send the problem to IT?" : `Check ${fix.check} of ${fix.of}: did it help?`} className="flex flex-col gap-2">
      {!asked && <p className="m-0 text-small text-ink-3">{over ? "About your problem from before: send it to IT?" : `Back to check ${fix.check} of ${fix.of}: how did it go?`}</p>}
      <div className="flex flex-wrap gap-2">
        {over ? [button("SEND_TO_IT"), button("STOP", "ghost")] : [button("FIXED"), button("NOT_FIXED"), button("CANT_DO"), button("SEND_TO_IT", "ghost")]}
      </div>
    </div>
  );
}

function AgentMessage({ item }: { item: AgentItem }) {
  const badges = item.steps.map(actionBadge).filter((b): b is NonNullable<typeof b> => b !== null);
  const rateId = item.savedId ?? item.id; // a new answer can be rated once it has been saved
  const toolCount = item.steps.length;
  // The checks come from one article. The others the search found weren't used.
  const from = item.steps.some((s) => s.tool === "start_fix" && s.outcome === "SUCCESS") ? "start_fix" : "search_docs";
  const sources = [
    ...new Set(
      item.steps
        .filter((s) => s.tool === from && s.message.startsWith("Found in: "))
        .flatMap((s) => s.message.slice("Found in: ".length).split("; ")),
    ),
  ];
  return (
    <MsgAgent>
      {(item.live || toolCount > 0) && (
        <Trace
          live={item.live}
          summary={`Used ${toolCount} tool${toolCount === 1 ? "" : "s"}`}
          steps={traceSteps(item.steps, item.live)}
          defaultOpen={false}
        />
      )}
      {item.live && <SlowNotice />}
      {item.text && <div className="whitespace-pre-wrap">{item.text}</div>}
      {sources.length > 0 && (
        <p className="m-0 text-small text-ink-3">
          {sources.length === 1 ? "Source" : "Sources"}: {sources.join(" · ")}
        </p>
      )}
      {item.error && <Callout tone="danger" title={item.error} />}
      {badges.length > 0 && (
        <Checks>
          {badges.map((b, i) => (
            <Badge key={i} tone={b.tone} dot>{b.text}</Badge>
          ))}
        </Checks>
      )}
      {!item.live && item.text && rateId && <Rate id={rateId} text={item.text} saved={item.vote ?? null} />}
    </MsgAgent>
  );
}

/** Thumbs and copy. A bad vote counts only once the person has said what was wrong. */
function Rate({ id, text, saved }: { id: string; text: string; saved: string | null }) {
  const [vote, setVote] = useState(saved);
  const [asking, setAsking] = useState(false);
  const save = async (next: "GOOD" | null) => {
    const before = vote;
    setVote(next);
    const r = await sendFeedback({ about: "ANSWER", id, vote: next }).catch(() => ({ ok: false, message: "That couldn't be saved. Try again." }));
    if (!r.ok) setVote(before);
    toast(r.message, { tone: r.ok ? "neutral" : "danger" });
  };
  return (
    <>
      <MsgActions
        vote={vote === "GOOD" ? "good" : vote === "BAD" ? "bad" : null}
        onVote={(v) => (v === "bad" ? setAsking(true) : void save(v === "good" ? "GOOD" : null))}
        copyText={() => text}
      />
      <BadDialog about="ANSWER" id={id} open={asking} onClose={() => setAsking(false)} onSent={() => { setAsking(false); setVote("BAD"); }} />
    </>
  );
}

function traceSteps(steps: SavedStep[], live?: boolean) {
  const done = steps.map((s) => ({ label: stepLabel(s), state: "done" as const }));
  return live ? [...done, { label: steps.length ? "Working on the next step" : "Reading your message", state: "now" as const }] : done;
}

function EmptyState({ firstName, suggestions, onPick }: { firstName: string; suggestions: string[]; onPick: (t: string) => void }) {
  return (
    <div className="flex flex-col gap-4 pt-[10vh]">
      <h1 className="text-h1 font-heading">Hi {firstName}, how can IT help?</h1>
      <p className="text-ink-2">
        Ask a question, request access to an app, check your laptop, or report a problem. I&apos;ll ask for approval where
        company policy needs it.
      </p>
      <div className="flex flex-wrap gap-2">
        {suggestions.map((s) => (
          <Button key={s} variant="secondary" size="sm" onClick={() => onPick(s)}>
            {s}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** After 20 seconds of work, says so, so a slow answer doesn't look like a frozen page. */
function SlowNotice() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 20_000);
    return () => clearTimeout(t);
  }, []);
  return slow ? <p className="m-0 text-small text-ink-3">This is taking longer than usual. You can keep waiting or press Stop.</p> : null;
}
