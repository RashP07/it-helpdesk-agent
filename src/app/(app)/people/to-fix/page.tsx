import { Suspense } from "react";
import { Card, CardText } from "@/components";
import { requirePage } from "@/lib/auth/current-user";
import { dbFor } from "@/lib/db";
import { same } from "@/lib/text";
import { Loading, NoAccess, PageShell } from "../../page-shell";
import { FixGroup, type Group } from "./fix-group";

export default function ToFixPage() {
  return (
    <PageShell title="To fix">
      <Suspense fallback={<Loading />}><Content /></Suspense>
    </PageShell>
  );
}

const SHOWN = 60;
const SECTIONS = [
  { kind: "MANAGER", title: "Choose the manager", lead: "The file named a manager we can't find. Until you choose, their requests go to your backup approver or an IT admin." },
  { kind: "OWNER", title: "Choose who has the device", lead: "The device is in the list, but with nobody." },
  { kind: "ROW", title: "Not brought in, or only partly", lead: "Correct these in your file and upload it again, or take them off the list." },
] as const;

async function Content() {
  const { user, allowed } = await requirePage("people");
  if (!allowed) return <NoAccess page="People" role={user.role} />;
  const items = await dbFor(user.org.id).fixItem.findMany({ orderBy: [{ upload: "asc" }, { line: "asc" }, { id: "asc" }] });
  if (!items.length) return <Card empty><CardText>Nothing to fix.</CardText></Card>;

  // The same missing manager for forty people is one question.
  const groups = new Map<string, Group>();
  for (const i of items) {
    const key = i.kind === "ROW" ? i.id : `${i.upload} ${i.kind} ${same(i.written)}`;
    const g = groups.get(key) ?? { key, kind: i.kind as Group["kind"], written: i.written, problem: i.problem, itemIds: [], about: [] };
    g.itemIds.push(i.id);
    if (g.about.length < 5) g.about.push(`${i.about} (row ${i.line})`);
    groups.set(key, g);
  }
  return SECTIONS.map((s) => {
    const all = [...groups.values()].filter((g) => g.kind === s.kind).sort((a, b) => b.itemIds.length - a.itemIds.length);
    return all.length > 0 && (
      <section key={s.kind} className="flex flex-col gap-3">
        <div>
          <h2 className="font-heading">{s.title}</h2>
          <p className="m-0 text-small text-ink-2">{s.lead}</p>
        </div>
        {all.slice(0, SHOWN).map((g) => <FixGroup key={g.key} group={g} />)}
        {all.length > SHOWN && <p className="m-0 text-caption text-ink-3">And {all.length - SHOWN} more. They show up here as you settle these.</p>}
      </section>
    );
  });
}
