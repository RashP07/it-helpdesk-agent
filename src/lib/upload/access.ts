// Uploading who already has which app. It records what's true today: no approvals, no install tickets, no
// messages. Because it skips approvals it has the same limits as recording one app by hand (people.ts).

import type { CurrentUser } from "@/lib/auth/load-user";
import { change, refuse, type Result } from "@/lib/change";
import { dbFor, type OrgTx } from "@/lib/db";
import { recordProblem } from "@/lib/people";
import { canOpenPage } from "@/lib/permissions";
import { same } from "@/lib/text";
import { mappingProblem, reader } from "./columns";
import { fingerprintOf, finder, fixLine, inParts, list, matcher, publicPart, saveAnswers, type Fix, type Input, type Preview } from "./shared";

const accessAdmin = (actor: CurrentUser) => (canOpenPage(actor, "people") ? null : "Only IT admins and company admins can record who has which app.");
type Plan = Preview & { added: { employeeId: string; appId: string }[]; said: string[]; fixes: Fix[] };

export async function planAccess(c: OrgTx, actor: CurrentUser, { rows, mapping, options, fileName }: Input): Promise<Plan> {
  const cell = reader(mapping);
  const [apps, people, grants] = await Promise.all([
    c.app.findMany({ include: { departments: true }, orderBy: { name: "asc" } }),
    c.employee.findMany({ select: { id: true, name: true, email: true, employeeNumber: true, active: true, startsOn: true, departmentId: true } }),
    c.grant.findMany({ select: { employeeId: true, appId: true } }),
  ]);
  const problem = accessAdmin(actor) ?? mappingProblem("access", mapping, 60) ?? (apps.length ? null : "Add your apps in Settings first, so the list has something to match.");
  const byId = new Map(apps.map((a) => [a.id, a]));
  const find = finder(people.map((p) => ({ ...p, number: p.employeeNumber })), options.byName);
  const names = await matcher(c, "APP", apps.map((a) => ({ value: a.id, label: a.name })), options.answers, false);
  const whole = new Set(apps.map((a) => same(a.name)));
  const have = new Set(grants.map((g) => `${g.employeeId} ${g.appId}`));

  const fixes: Fix[] = [];
  const added: Plan["added"] = [];
  const said: string[] = [], odd: string[] = [];
  let already = 0, left = 0;
  for (const row of problem ? [] : rows) {
    const [writtenPerson, writtenApps] = [cell(row, "person"), cell(row, "app")];
    const wrong = (problem: string, written: string) => { fixes.push({ kind: "ROW", line: row.line, about: writtenPerson || "no person", written, problem }); };
    if (!writtenPerson) { wrong("There's no person in this row.", writtenApps); continue; }
    if (!writtenApps) { wrong("There's no app in this row.", ""); continue; }
    const person = find.find(writtenPerson);
    if (typeof person === "string") { wrong(person, writtenApps); continue; }
    // A name with a comma in it, such as "Payroll, India", isn't cut in two.
    const parts = whole.has(same(writtenApps)) ? [writtenApps] : writtenApps.split(/[,;|]/).map((x) => x.trim()).filter(Boolean);
    for (const part of parts) {
      const id = names.find(part);
      if (!id) continue; // a question
      if (id === "skip") { left++; continue; }
      const app = byId.get(id)!;
      const key = `${person.id} ${id}`;
      if (have.has(key)) { already++; continue; }
      const why = recordProblem(actor, person.id, app);
      if (why) { wrong(why, app.name); continue; }
      have.add(key);
      added.push({ employeeId: person.id, appId: id });
      said.push(`${person.name}: ${app.name}`);
      if (!app.allStaff && !app.departments.some((d) => d.departmentId === person.departmentId)) odd.push(`${person.name}: ${app.name}`);
    }
  }
  const questions = [...names.questions.values()];
  const problems = problem ? [problem] : [];
  if (questions.some((q) => q.open)) problems.push("Say which app each unknown name means, then check again. An app that isn't in the list has to be added in Settings first.");
  const lists = [
    list("Will be recorded", "info", said),
    list("Their department isn't allowed this app. It's recorded anyway, because they have it. Check if they still need it", "warning", odd),
    list("Will wait in your “to fix” list", "warning", fixes.map(fixLine)),
  ].filter((l) => l.total);
  return {
    added, said, fixes, problems, questions, lists, names: find.fits, askDates: false,
    counts: [{ label: "new", n: added.length }, { label: "already recorded", n: already }, { label: "to fix", n: fixes.length }, ...(left ? [{ label: "left out", n: left }] : [])],
    ready: added.length, fingerprint: fingerprintOf([fileName, added, fixes, problems]),
  };
}

export const applyAccess = (actor: CurrentUser, input: Input, fingerprint: string): Promise<Result> =>
  change(actor, "upload_access", { file: input.fileName, rows: input.rows.length }, { notAllowed: accessAdmin(actor), clash: "Someone got one of these apps a moment ago. Check the list again.", timeoutMs: 120_000 }, async (tx) => {
    const p = await planAccess(tx, actor, input);
    if (p.problems.length) refuse(p.problems.join(" "));
    if (p.fingerprint !== fingerprint) refuse("Something changed since you checked the list. Check it again before recording it.");
    await saveAnswers(tx, p.questions, input.options.answers, new Map());
    for (const part of inParts(p.added)) await tx.grant.createMany({ data: part.map((g) => ({ ...g, source: "RECORDED" })) });
    // A request for something they have already doesn't need a decision any more.
    const got = new Set(p.added.map((g) => `${g.employeeId} ${g.appId}`));
    const waiting = (await tx.approval.findMany({ where: { status: "PENDING" }, select: { id: true, requesterId: true, appId: true } })).filter((a) => got.has(`${a.requesterId} ${a.appId}`));
    for (const part of inParts(waiting)) {
      await tx.approval.updateMany({ where: { id: { in: part.map((a) => a.id) }, status: "PENDING" }, data: { status: "DENIED", decisionNote: "Not needed: they already have it", decidedById: actor.id, decidedAt: new Date() } });
    }
    await tx.fixItem.deleteMany({ where: { upload: "ACCESS" } });
    for (const part of inParts(p.fixes)) await tx.fixItem.createMany({ data: part.map(({ kind, line, about, written, problem }) => ({ upload: "ACCESS", kind, line, about, written, problem })) });
    return {
      message: `Recorded ${p.added.length} ${p.added.length === 1 ? "app" : "apps"} that people already have.${p.fixes.length ? ` ${p.fixes.length} thing(s) to fix.` : ""}`,
      record: { file: input.fileName, rows: input.rows.length, added: p.said, toFix: p.fixes.length },
    };
  });

export const previewAccess = async (actor: CurrentUser, input: Input) => publicPart(await planAccess(dbFor(actor.org.id), actor, input));
