"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertDialog, AlertDialogClose, Button, Callout, ChoiceList, Field, Input, RadioChoice, RadioGroup, Textarea, toast } from "@/components";
import { deleteOneArticle, saveOneArticle } from "./actions";

type Readers = "all" | "MANAGER,IT_ADMIN" | "IT_ADMIN";
type Article = { id: string; title: string; body: string; roles: Readers; seen: string };
const MAX = 20_000;

export function ArticleForm({ article }: { article?: Article }) {
  const router = useRouter();
  const [v, setV] = useState({ title: article?.title ?? "", body: article?.body ?? "", roles: article?.roles ?? ("all" as Readers) });
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      setProblem(null);
      const r = await saveOneArticle({ id: article?.id ?? null, seen: article?.seen ?? null, ...v });
      if (!r.ok) return setProblem(r.message);
      toast(r.message, { tone: "success" });
      router.push("/articles");
    });
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <Field label="Title" hint="Write it the way people ask, such as “Connect to the office Wi-Fi”."><Input value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} maxLength={120} autoComplete="off" /></Field>
      <Field label="Text" count={`${v.body.length.toLocaleString("en-IN")} of ${MAX.toLocaleString("en-IN")}`} hint="Start a line with ## to make a heading. One topic under each heading gives the best answers. For a problem, start each thing to try with “- ”: the agent goes through them one at a time. Don't write passwords here.">
        <Textarea rows={14} maxRows={30} value={v.body} onValueChange={(body) => setV((x) => ({ ...x, body }))} placeholder={"Use the network “Office” with your work email.\n\n## If it doesn't connect\nForget the network, then join again."} />
      </Field>
      <ChoiceList legend="Who can read it?">
        <RadioGroup value={v.roles} onValueChange={(roles) => setV({ ...v, roles: roles as Readers })}>
          <RadioChoice value="all" label="Everyone" />
          <RadioChoice value="MANAGER,IT_ADMIN" label="Managers and IT" />
          <RadioChoice value="IT_ADMIN" label="IT only" description="For steps employees shouldn't see. The agent won't mention it to them." />
        </RadioGroup>
      </ChoiceList>
      {problem && <Callout tone="danger" title="Not saved" role="alert">{problem}</Callout>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" loading={pending} disabled={pending || !v.title.trim() || !v.body.trim() || v.body.length > MAX}>Save article</Button>
        {article && (
          <AlertDialog
            open={asking} onOpenChange={setAsking}
            trigger={<Button variant="ghost" disabled={pending}>Delete</Button>}
            title={`Delete “${article.title}”?`} description="The agent stops using it at once. This can't be undone."
            footer={
              <>
                <AlertDialogClose render={<Button variant="ghost">Keep article</Button>} />
                <Button variant="danger" disabled={pending} onClick={() => start(async () => { const r = await deleteOneArticle(article.id); toast(r.message, { tone: r.ok ? "success" : "danger" }); if (r.ok) router.push("/articles"); })}>Delete article</Button>
              </>
            }
          />
        )}
      </div>
    </form>
  );
}
