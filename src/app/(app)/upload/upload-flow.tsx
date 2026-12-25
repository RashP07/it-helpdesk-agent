"use client";

import { useState, useTransition } from "react";
import NextLink from "next/link";
import {
  Button, Callout, Card, CardBody, CheckboxChoice, ChoiceList, FileDrop, LinkButton, RadioChoice, RadioGroup, Select,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Accordion, AccordionItem, toast,
} from "@/components";
import { COLUMNS, mappingProblem, type Kind, type Mapping } from "@/lib/upload/columns";
import type { Options, Preview } from "@/lib/upload/shared";
import { bringIn, checkList, openList } from "./actions";

type Opened = { header: string[]; sample: string[][]; rows: number };
const FRESH: Options = { answers: {}, byName: false, dates: null };
const NONE = "none";
const say = (n: number) => n.toLocaleString("en-IN");

export function UploadFlow({ kind, template, doneHref }: { kind: Kind; template: string; doneHref: string }) {
  const [file, setFile] = useState<File | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [options, setOptions] = useState<Options>(FRESH);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();

  // The page keeps the file and sends it with every step: nothing is stored on the server in between.
  const form = (f: File, extra: object) => {
    const data = new FormData();
    data.set("file", f);
    data.set("step", JSON.stringify({ kind, ...extra }));
    return data;
  };
  /** A file that was moved, changed or is too big for the server throws here. */
  const go = (act: () => Promise<void>) =>
    start(async () => {
      setProblem(null);
      try { await act(); } catch { setProblem("The file couldn't be sent. If you just changed it, choose it again."); }
    });

  const choose = (f: File) =>
    go(async () => {
      setFile(f); setOpened(null); setPreview(null); setOptions(FRESH); setDone(null);
      if (f.size > 2_000_000) return setProblem("The file is larger than 2 MB. Split it into smaller files, or remove columns you don't need.");
      const r = await openList(form(f, {}));
      if (!r.ok) return setProblem(r.message);
      setOpened(r); setMapping(r.mapping);
    });

  const check = (next: Options = options) =>
    go(async () => {
      setOptions(next);
      const r = await checkList(form(file!, { mapping, options: next }));
      if (!r.ok) return setProblem(r.message);
      setPreview(r.preview);
      // Suggested answers are filled in, ready to be corrected.
      setOptions({ ...next, answers: { ...Object.fromEntries(r.preview.questions.filter((q) => q.answer).map((q) => [q.key, q.answer])), ...next.answers } });
    });

  const confirm = () =>
    go(async () => {
      const r = await bringIn(form(file!, { mapping, options, fingerprint: preview!.fingerprint }));
      if (!r.ok) { setPreview(null); return setProblem(r.message); }
      toast(r.message, { tone: "success" });
      setDone(r.message); setOpened(null); setPreview(null); setFile(null);
    });

  if (done) {
    return (
      <Callout
        tone="success" title={done} role="status"
        action={<><Button size="sm" onClick={() => setDone(null)}>Upload another</Button><LinkButton size="sm" render={<NextLink href={doneHref} />}>See the list</LinkButton></>}
      >
        {/to fix/.test(done) ? <>Some rows need an answer from you. Open <NextLink className="underline" href="/people/to-fix">To fix</NextLink> to settle them.</> : "The file itself wasn't kept."}
      </Callout>
    );
  }

  const missing = opened && mappingProblem(kind, mapping, opened.header.length);
  const unanswered = preview?.questions.some((q) => !options.answers[q.key]);
  const changedAnswers = preview?.questions.some((q) => q.open || options.answers[q.key] !== q.answer);
  return (
    <div className="flex flex-col gap-6">
      <FileDrop
        label="Choose a CSV or Excel file, or drop it here" accept=".csv,.xlsx,.txt,.tsv" fileName={file?.name} onFile={choose} disabled={pending}
        hint={<span>Up to 10,000 rows and 2 MB. The first row should have the column names. <a className="underline" href={template} download>Download an example</a></span>}
      />
      {problem && <Callout tone="danger" title="That didn't work" role="alert">{problem}</Callout>}
      {pending && !opened && !problem && <p className="m-0 text-small text-ink-3" role="status">Reading the file…</p>}

      {opened && !preview && (
        <section className="flex flex-col gap-4">
          <div>
            <h2 className="font-heading">Which column is which?</h2>
            <p className="m-0 text-small text-ink-2">{say(opened.rows)} rows found. We guessed the columns: check them.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {COLUMNS[kind].map((c) => (
              <Select
                key={c.id} label={c.required ? c.label : `${c.label} (optional)`} hint={c.hint}
                value={mapping[c.id] == null ? NONE : String(mapping[c.id])}
                onValueChange={(v) => setMapping({ ...mapping, [c.id]: v === NONE ? null : Number(v) })}
                groups={[{ options: [{ value: NONE, label: "Not in the file" }, ...opened.header.map((h, i) => ({ value: String(i), label: h || `Column ${i + 1}`, meta: opened.sample[0]?.[i] || undefined }))] }]}
              />
            ))}
          </div>
          {missing && <p className="m-0 text-small text-ink-2">{missing}</p>}
          <div><Button variant="primary" loading={pending} disabled={pending || !!missing} onClick={() => check()}>Check the list</Button></div>
        </section>
      )}

      {preview && (
        <section className="flex flex-col gap-4">
          <div>
            <h2 className="font-heading">What will happen</h2>
            <p className="m-0 text-small text-ink-2">Nothing has changed yet.</p>
          </div>
          <dl className="m-0 grid grid-cols-2 gap-3 sm:grid-cols-5">
            {preview.counts.map((c) => (
              <Card key={c.label}><CardBody><dt className="text-caption text-ink-3">{c.label}</dt><dd className="m-0 text-h2 tabular-nums">{say(c.n)}</dd></CardBody></Card>
            ))}
          </dl>

          {preview.questions.length > 0 && (
            <div className="flex flex-col gap-3">
              <h3 className="text-subtitle font-heading">What do these names mean?</h3>
              <p className="m-0 text-small text-ink-2">We&apos;ll remember your answers for the next file.</p>
              <Table>
                <TableHeader><TableRow><TableHead>In the file</TableHead><TableHead>Rows</TableHead><TableHead>Means</TableHead></TableRow></TableHeader>
                <TableBody>
                  {preview.questions.map((q) => (
                    <TableRow key={q.key}>
                      <TableCell>{q.written || <span className="text-ink-3">{q.kind === "OFFICE" ? "No office" : "No department"}</span>}</TableCell>
                      <TableCell>{say(q.rows)}</TableCell>
                      <TableCell className="min-w-56">
                        <Select
                          label={`${q.written || "Empty"} means`} hideLabel value={options.answers[q.key] ?? ""}
                          onValueChange={(v) => setOptions({ ...options, answers: { ...options.answers, [q.key]: v } })}
                          groups={[{ options: [{ value: "", label: "Choose" }, ...q.options] }]}
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          {preview.askDates && (
            <ChoiceList legend="How are dates like 03/04/2026 written?">
              <RadioGroup value={options.dates ?? ""} onValueChange={(v) => check({ ...options, dates: v as "DMY" | "MDY" })}>
                <RadioChoice value="DMY" label="Day first: 3 April 2026" />
                <RadioChoice value="MDY" label="Month first: March 4, 2026" />
              </RadioGroup>
            </ChoiceList>
          )}

          {(preview.names > 0 || options.byName) && (
            <CheckboxChoice
              checked={options.byName} disabled={pending} onCheckedChange={(on) => check({ ...options, byName: on === true })}
              label="Match people by name where only one person has that name"
              description={`The file has names instead of emails in ${say(preview.names)} ${preview.names === 1 ? "row" : "rows"}. Names we can't be sure about still go to the “to fix” list.`}
            />
          )}

          {preview.lists.length > 0 && (
            <Accordion multiple defaultValue={preview.lists.filter((l) => l.tone === "warning").map((l) => l.title)}>
              {preview.lists.map((l) => (
                <AccordionItem key={l.title} value={l.title} title={`${l.title} (${say(l.total)})`}>
                  <ul className="m-0 flex max-h-72 list-none flex-col gap-1 overflow-y-auto p-0 text-small">
                    {l.lines.map((line, i) => <li key={i} className="break-words">{line}</li>)}
                    {l.total > l.lines.length && <li className="text-ink-3">and {say(l.total - l.lines.length)} more</li>}
                  </ul>
                </AccordionItem>
              ))}
            </Accordion>
          )}

          {preview.problems.map((p) => <Callout key={p} tone="warning" title={p} />)}
          <div className="flex flex-wrap gap-2">
            {changedAnswers || preview.problems.length ? (
              <Button variant="primary" loading={pending} disabled={pending || unanswered || (preview.askDates && !options.dates)} onClick={() => check()}>Check again</Button>
            ) : (
              <Button variant="primary" loading={pending} disabled={pending || (preview.ready === 0 && !preview.counts.some((c) => c.label === "to fix" && c.n))} onClick={confirm}>
                {preview.ready ? `Bring in ${say(preview.ready)}` : "Nothing new to bring in"}
              </Button>
            )}
            <Button variant="ghost" disabled={pending} onClick={() => setPreview(null)}>Back to the columns</Button>
          </div>
        </section>
      )}
    </div>
  );
}
