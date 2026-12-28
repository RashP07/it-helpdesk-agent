// Uploading the list of employees. Everyone in it already works here, so nobody gets a laptop ticket,
// starter apps or a welcome message: that's for new joiners (planJoin in jml.ts).
//
// - Recognised by employee number, then email. Never by name.
// - Good rows go in. A row with a problem, or a manager we can't find, waits in the "to fix" list.
// - Someone missing from the file is only shown. Someone who left isn't brought back.
// - A file never makes an admin. People others report to become managers, so they can approve requests.

import { randomUUID } from "node:crypto";
import type { CurrentUser } from "@/lib/auth/load-user";
import { change, refuse, type Result } from "@/lib/change";
import { dbFor, type OrgTx } from "@/lib/db";
import { accessInDepartment, followManager, run, withAccess } from "@/lib/jml";
import { emailChanged, writeEmails } from "@/lib/email";
import { emailChangeProblem, endSignIn } from "@/lib/people";
import { canOpenPage } from "@/lib/permissions";
import { newId } from "@/lib/settings";
import { EMAIL, label, same } from "@/lib/text";
import { mappingProblem, reader } from "./columns";
import { fingerprintOf, finder, fixLine, inParts, list, matcher, publicPart, saveAnswers, type Fix, type Input, type Preview, type Someone } from "./shared";

type Person = Someone & {
  title: string; role: string; orgAdmin: boolean; departmentId: string; location: string; managerId: string | null; account: { id: string } | null;
  /** Its row in the file; 0 if it isn't in there. */
  line: number;
  isNew: boolean;
};
/** What this person will be after the upload, where that differs. */
type Update = { person: Person; data: Partial<Pick<Person, "name" | "email" | "number" | "title" | "departmentId" | "location">>; said: string[] };
type Plan = Preview & {
  added: Person[]; updates: Update[]; managers: { person: Person; managerId: string }[]; promoted: Person[];
  fixes: Fix[]; inFile: string[]; missing: number;
};

const peopleAdmin = (actor: CurrentUser) => (canOpenPage(actor, "people") ? null : "Only IT admins and company admins can upload employees.");

export async function planPeople(c: OrgTx, actor: CurrentUser, { rows, mapping, options, fileName }: Input): Promise<Plan> {
  const problem = peopleAdmin(actor) ?? mappingProblem("people", mapping, 60);
  const cell = reader(mapping);
  const [here, accounts, departments, offices] = await Promise.all([
    c.employee.findMany({ orderBy: { createdAt: "asc" } }),
    c.account.findMany({ select: { id: true, employeeId: true } }),
    c.department.findMany({ orderBy: { name: "asc" } }),
    c.office.findMany({ orderBy: { name: "asc" } }),
  ]);
  const accountOf = new Map(accounts.map((a) => [a.employeeId, { id: a.id }]));
  const people: Person[] = here.map((e) => ({ ...e, account: accountOf.get(e.id) ?? null, number: e.employeeNumber, line: 0, isNew: false }));
  const byEmail = new Map(people.map((p) => [p.email, p]));
  const byNumber = new Map(people.filter((p) => p.number).map((p) => [same(p.number!), p]));
  const deptOptions = departments.map((d) => ({ value: d.id, label: d.name }));
  const officeOptions = offices.map((o) => ({ value: o.id, label: o.name }));
  const depts = await matcher(c, "DEPARTMENT", deptOptions, options.answers, actor.orgAdmin);
  const places = await matcher(c, "OFFICE", officeOptions, options.answers, actor.orgAdmin);
  const nameOf = (options: { value: string; label: string }[], id: string) => options.find((o) => o.value === id)?.label ?? id.replace(/^new:/, "");

  const fixes: Fix[] = [];
  const added: Person[] = [];
  const updates: Update[] = [];
  const inFile: { person: Person; manager: string; line: number }[] = [];
  const seen = new Map<string, { line: number; text: string }>();
  let repeated = 0, untouched = 0, noTitle = 0;
  // Someone whose own row is left alone can still be a manager: their number in the file finds them, but isn't saved.
  const onlyToFind = new Map<string, string>();

  // 1. Each row: who is it, and what does it change?
  for (const row of problem ? [] : rows) {
    const [first, last] = [cell(row, "firstName"), cell(row, "lastName")];
    const name = label(cell(row, "name") || `${first} ${last}`);
    const rawEmail = cell(row, "email");
    const email = (/<([^>]+)>/.exec(rawEmail)?.[1] ?? rawEmail).replace(/^mailto:/i, "").trim().toLowerCase();
    const number = label(cell(row, "number"), 40) || null;
    const about = name || email || number || "no name";
    const wrong = (problem: string, written = email) => { fixes.push({ kind: "ROW", line: row.line, about, written, problem }); };

    if (!email) { wrong("There's no work email, so they can't be added.", name); continue; }
    if (!EMAIL.test(email)) { wrong(`"${email}" isn't an email address.`); continue; }
    const text = JSON.stringify(row.cells);
    const earlier = seen.get(`@${email}`) ?? (number ? seen.get(`#${same(number)}`) : undefined);
    if (earlier) {
      if (earlier.text === text) repeated++;
      else wrong(`Row ${earlier.line} has the same email or employee number. That row was used.`);
      continue;
    }
    seen.set(`@${email}`, { line: row.line, text });
    if (number) seen.set(`#${same(number)}`, { line: row.line, text });

    const [a, b] = [number ? byNumber.get(same(number)) : undefined, byEmail.get(email)];
    if (a && b && a !== b) { wrong(`Employee number ${number} is ${a.name}'s, but the email is ${b.name}'s.`); continue; }
    const person = a ?? b;
    if (person?.startsOn && !person.active) { wrong(`${person.name} hasn't started yet. Change their details on their page.`); continue; }
    if (person && !person.active) { wrong(`${person.name} left the company. If they're back, open their page and choose Rejoin.`); continue; }
    if (person && a && !b && name && same(name) !== same(person.name)) {
      wrong(`Employee number ${number} is ${person.name}'s, but the name and email are both different. If it's the same person, change them on their page.`);
      continue;
    }
    if (person && b && !a && number && b.number && name && same(name) !== same(b.name)) {
      wrong(`${b.name} has this email, with employee number ${b.number}. If ${name} is someone new with an old email, change ${b.name}'s email first.`);
      continue;
    }
    if (person?.line) { wrong(`Row ${person.line} is about the same person (${person.name}). That row was used.`); continue; }
    if (!person && name.length < 2) { wrong("There's no name.", email); continue; }

    const writtenDept = cell(row, "department"), writtenOffice = cell(row, "location");
    // An empty cell never wipes what we know. For someone new it has to be filled in.
    const departmentId = !writtenDept && person ? person.departmentId : depts.find(writtenDept);
    const location = !writtenOffice && person ? person.location : !writtenOffice && offices.length === 1 ? offices[0].id : places.find(writtenOffice);
    const title = label(cell(row, "title"));

    if (!person) {
      if (!title) noTitle++;
      const p: Person = {
        id: `row:${row.line}`, name, email, number, title: title || "Employee", role: "EMPLOYEE", orgAdmin: false, active: true, account: null,
        departmentId: departmentId ?? "", location: location ?? "", managerId: null, line: row.line, isNew: true,
      };
      added.push(p);
      inFile.push({ person: p, manager: cell(row, "manager"), line: row.line });
      continue;
    }

    person.line = row.line;
    const data: Update["data"] = {};
    const said: string[] = [];
    const set = <K extends keyof Update["data"]>(key: K, value: Person[K], what: string, from: string | null, to: string) => {
      data[key] = value as Update["data"][K];
      said.push(`${what}: ${from || "none"} → ${to}`);
    };
    if (name && name !== person.name) set("name", name, "Name", person.name, name);
    if (number && number !== person.number) set("number", number, "Employee number", person.number, number);
    if (title && title !== person.title) set("title", title, "Title", person.title, title);
    if (location && location !== person.location) set("location", location, "Office", nameOf(officeOptions, person.location), nameOf(officeOptions, location));
    if (departmentId && departmentId !== person.departmentId) {
      if (person.role === "IT_ADMIN" && departmentId !== "IT") wrong("They're an IT admin, so they stay in IT. Change their role on their page first.", writtenDept);
      else set("departmentId", departmentId, "Department", nameOf(deptOptions, person.departmentId), nameOf(deptOptions, departmentId));
    }
    if (email !== person.email) {
      const why = emailChangeProblem(actor, person);
      if (why) wrong(why);
      else set("email", email, "Email", person.email, `${email}${person.account ? " (signed out, now signs in with this email)" : ""}`);
    }
    if (data.number && !person.number && (person.id === actor.id || (person.orgAdmin && !actor.orgAdmin))) onlyToFind.set(person.id, data.number);
    if (said.length && person.id === actor.id) { untouched++; }
    else if (said.length && person.orgAdmin && !actor.orgAdmin) wrong(`${person.name} is a company admin. Only another company admin can change their record.`);
    else if (said.length) updates.push({ person, data, said });
    if (person.id !== actor.id && !(person.orgAdmin && !actor.orgAdmin)) inFile.push({ person, manager: cell(row, "manager"), line: row.line });
  }

  // 2. Managers: found among everyone here plus everyone in the file, by their email or number after the upload.
  const after = new Map(updates.map((u) => [u.person.id, u.data]));
  const everyone = [...people, ...added].map((p) => ({ ...p, email: after.get(p.id)?.email ?? p.email, number: after.get(p.id)?.number ?? p.number ?? onlyToFind.get(p.id) ?? null }));
  const byId = new Map([...people, ...added].map((p) => [p.id, p]));
  const find = finder(everyone, options.byName);
  const managerOf = new Map([...people, ...added].map((p) => [p.id, p.managerId]));
  const chosen = new Map<string, { managerId: string; line: number; written: string }>();
  const noManager = (p: Person, line: number, written: string, problem: string) => fixes.push({ kind: "MANAGER", line, about: p.name, written, problem, employeeId: p.id });
  for (const { person, manager, line } of inFile) {
    if (!manager) continue;
    const m = find.find(manager);
    if (typeof m === "string") { noManager(person, line, manager, m); continue; }
    if (m.id === person.id) continue; // how some systems write "nobody above them"
    if (m.role === "EMPLOYEE" && !m.isNew && (m.id === actor.id || (m.orgAdmin && !actor.orgAdmin))) {
      noManager(person, line, manager, `${m.name} isn't a manager yet. A company admin other than them has to change that first.`);
      continue;
    }
    chosen.set(person.id, { managerId: m.id, line, written: manager });
    managerOf.set(person.id, m.id);
  }
  // A manages B manages A: nobody in the circle gets the manager from the file.
  for (let again = true; again;) {
    again = false;
    const done = new Set<string>();
    for (const start of chosen.keys()) {
      const path: string[] = [];
      let at: string | null | undefined = start;
      while (at && !done.has(at) && !path.includes(at)) { path.push(at); at = managerOf.get(at); }
      if (at && path.includes(at)) {
        const circle = path.slice(path.indexOf(at)).filter((id) => chosen.has(id));
        const names = circle.map((id) => byId.get(id)!.name);
        for (const id of circle) {
          const was = chosen.get(id)!;
          chosen.delete(id);
          managerOf.set(id, byId.get(id)!.managerId);
          noManager(byId.get(id)!, was.line, was.written, `Reporting goes in a circle: ${names.slice(0, 4).join(", ")}${names.length > 4 ? "…" : ""}.`);
        }
        again = circle.length > 0;
      }
      for (const id of path) done.add(id);
    }
  }
  const managers = [...chosen].map(([id, m]) => ({ person: byId.get(id)!, managerId: m.managerId })).filter((m) => m.person.managerId !== m.managerId);
  for (const m of managers) if (!m.person.isNew) {
    const said = `Manager: ${m.person.managerId ? byId.get(m.person.managerId)?.name : "none"} → ${byId.get(m.managerId)!.name}`;
    const u = updates.find((x) => x.person === m.person);
    if (u) u.said.push(said); else updates.push({ person: m.person, data: {}, said: [said] });
  }
  const promoted = [...new Set([...chosen.values()].map((m) => m.managerId))].map((id) => byId.get(id)!).filter((p) => p.role === "EMPLOYEE");

  // Another department can mean losing apps. That has to be visible before, not after.
  for (const part of inParts(updates.filter((u) => u.data.departmentId), 40)) {
    const full = new Map((await c.employee.findMany({ where: { id: { in: part.map((u) => u.person.id) } }, include: withAccess })).map((e) => [e.id, e]));
    for (const u of part) {
      const to = u.data.departmentId!;
      u.said.push(...(await accessInDepartment(c, full.get(u.person.id)!, { id: to, name: nameOf(deptOptions, to) })).changes);
    }
  }

  // 3. Everything the person should see before saying yes.
  const missing = people.filter((p) => p.active && !p.line && p.id !== actor.id);
  const questions = [...depts.questions.values(), ...places.questions.values()];
  const problems = problem ? [problem] : [];
  if (questions.some((q) => q.open)) problems.push("Say what the unknown names mean, then check again.");
  if (questions.some((q) => options.answers[q.key] === "new" && q.written.length > 40)) problems.push("A new department or office can have at most 40 letters.");
  const domains = new Map<string, number>();
  for (const p of [...people.filter((x) => x.active), ...added]) { const d = p.email.split("@")[1]; domains.set(d, (domains.get(d) ?? 0) + 1); }
  const usual = [...domains].sort((a, b) => b[1] - a[1])[0]?.[0];
  const odd = added.filter((p) => p.email.split("@")[1] !== usual && (domains.get(p.email.split("@")[1]) ?? 0) <= 3);
  const changed = updates.map((u) => `${u.person.name}: ${u.said.join("; ")}`);
  const noBoss = added.filter((p) => !managerOf.get(p.id) && !fixes.some((f) => f.employeeId === p.id));

  const lists = [
    list("New here", "info", added.map((p) => `${p.name}, ${p.title}, ${p.departmentId ? nameOf(deptOptions, p.departmentId) : "department to choose"}`)),
    list("Changes", "info", changed),
    list("Will wait in your “to fix” list", "warning", fixes.map(fixLine)),
    list("Check these emails: they're at a different domain from everyone else", "warning", odd.map((p) => `${p.name}, ${p.email}`)),
    list("Become managers, because others report to them", "neutral", promoted.map((p) => p.name)),
    list("Have no manager, so your backup approver or an IT admin decides their requests", "neutral", noBoss.map((p) => p.name)),
    list("Here, but not in the file. Nothing happens to them: if someone has left, offboard them on their page", "neutral", missing.map((p) => `${p.name}, ${p.email}`)),
  ].filter((l) => l.total);
  if (untouched) lists.push(list("Your own row was left alone. Another admin can change your record", "neutral", [actor.name]));
  if (noTitle) lists.push(list("No job title in the file: they get “Employee” for now", "neutral", [`${noTitle} ${noTitle === 1 ? "person" : "people"}`]));
  if (repeated) lists.push(list("Exact copies of an earlier row were skipped", "neutral", [`${repeated} ${repeated === 1 ? "row" : "rows"}`]));

  const plan = {
    added, updates, managers, promoted, fixes, missing: missing.length, inFile: inFile.map((x) => x.person.id),
    problems, questions, lists, names: find.fits, askDates: false,
    counts: [
      { label: "new", n: added.length }, { label: "changed", n: updates.length },
      { label: "the same", n: people.filter((p) => p.line).length - updates.length }, { label: "to fix", n: fixes.length }, { label: "not in the file", n: missing.length },
    ],
    ready: added.length + updates.length,
  };
  return { ...plan, fingerprint: fingerprintOf([fileName, added, updates.map((u) => [u.person.id, u.said]), managers.map((m) => [m.person.id, m.managerId]), promoted.map((p) => p.id), fixes, problems, missing.length]) };
}

export const applyPeople = (actor: CurrentUser, input: Input, fingerprint: string): Promise<Result> =>
  change(actor, "upload_people", { file: input.fileName, rows: input.rows.length }, { notAllowed: peopleAdmin(actor), clash: "Someone's email or employee number was taken a moment ago. Check the list again.", timeoutMs: 120_000 }, async (tx) => {
    const p = await planPeople(tx, actor, input);
    if (p.problems.length) refuse(p.problems.join(" "));
    if (p.fingerprint !== fingerprint) refuse("Something changed since you checked the list. Check it again before bringing people in.");

    // Departments and offices the person asked to add.
    const ids = new Map<string, string>();
    for (const q of p.questions.filter((q) => input.options.answers[q.key] === "new")) {
      const table = q.kind === "DEPARTMENT" ? "department" : "office";
      const id = await newId(q.written, "_", (x) => (table === "department" ? tx.department.findFirst({ where: { id: x } }) : tx.office.findFirst({ where: { id: x } })));
      if (table === "department") await tx.department.create({ data: { id, name: q.written } });
      else await tx.office.create({ data: { id, name: q.written } });
      ids.set(`${q.kind}:${same(q.written)}`, id);
    }
    await saveAnswers(tx, p.questions, input.options.answers, ids);
    const real = (kind: "DEPARTMENT" | "OFFICE", id: string) => (id.startsWith("new:") ? ids.get(`${kind}:${same(id.slice(4))}`)! : id);

    // Emails and numbers move out of the way first, so two people can swap them.
    const swaps = p.updates.filter((u) => u.data.email || u.data.number);
    for (const { person, data } of swaps) await tx.employee.update({ where: { id: person.id }, data: { ...(data.email && { email: `${person.id}@moving.invalid` }), ...(data.number && { employeeNumber: null }) } });

    const newIds = new Map(p.added.map((a) => [a.id, randomUUID()]));
    const idOf = (id: string) => newIds.get(id) ?? id;
    const promoted = new Set(p.promoted.map((x) => x.id));
    const rows = p.added.map((a) => ({
      id: idOf(a.id), name: a.name, email: a.email, employeeNumber: a.number, title: a.title, role: promoted.has(a.id) ? "MANAGER" : "EMPLOYEE",
      departmentId: real("DEPARTMENT", a.departmentId), location: real("OFFICE", a.location),
    }));
    for (const part of inParts(rows)) await tx.employee.createMany({ data: part });
    const managerOf = new Map(p.managers.map((m) => [m.person.id, idOf(m.managerId)]));
    for (const part of inParts(rows)) {
      await tx.roleHistory.createMany({
        data: part.map((r) => ({ employeeId: r.id, event: "ADDED", newTitle: r.title, newRole: r.role, newDepartmentId: r.departmentId, newLocation: r.location, source: "UPLOAD", changedById: actor.id })),
      });
    }

    const newEmails: { id: string; name: string; email: string }[] = [];
    for (const { person, data } of p.updates) {
      const { number, departmentId, location, ...rest } = data;
      if (data.email && (await endSignIn(tx, person.id))) newEmails.push({ id: person.id, name: person.name, email: person.email });
      const next = { ...rest, ...(number && { employeeNumber: number }), ...(departmentId && { departmentId: real("DEPARTMENT", departmentId) }), ...(location && { location: real("OFFICE", location) }) };
      if (Object.keys(next).length) await tx.employee.update({ where: { id: person.id }, data: next });
    }
    await writeEmails(tx, newEmails.map((m) => emailChanged(actor.org.name, m, actor.name)));
    // One update per manager, not per person.
    const teams = new Map<string, string[]>();
    for (const [id, managerId] of managerOf) teams.set(managerId, [...(teams.get(managerId) ?? []), idOf(id)]);
    for (const [managerId, team] of teams) for (const part of inParts(team)) await tx.employee.updateMany({ where: { id: { in: part } }, data: { managerId } });
    const risen = p.promoted.filter((x) => !x.isNew);
    if (risen.length) await tx.employee.updateMany({ where: { id: { in: risen.map((x) => x.id) }, role: "EMPLOYEE" }, data: { role: "MANAGER" } });

    // People who were already here: their history, their apps in a new department, and where their requests wait.
    const updated = new Map(p.updates.map((u) => [u.person.id, u]));
    const depts = new Map((await tx.department.findMany()).map((d) => [d.id, d]));
    for (const person of new Set([...p.updates.map((u) => u.person), ...risen])) {
      const data = updated.get(person.id)?.data ?? {};
      const dept = data.departmentId ? depts.get(real("DEPARTMENT", data.departmentId))! : null;
      const manager = managerOf.get(person.id);
      if (data.title || dept || data.location || manager || promoted.has(person.id)) {
        await tx.roleHistory.create({
          data: {
            employeeId: person.id, event: "MOVED", source: "UPLOAD", changedById: actor.id, oldTitle: person.title, newTitle: data.title ?? person.title,
            oldRole: person.role, newRole: promoted.has(person.id) ? "MANAGER" : person.role, oldDepartmentId: person.departmentId, newDepartmentId: dept?.id ?? person.departmentId,
            oldManagerId: person.managerId, newManagerId: manager ?? person.managerId, oldLocation: person.location, newLocation: data.location ? real("OFFICE", data.location) : person.location,
          },
        });
      }
      if (dept) {
        const access = await accessInDepartment(tx, await tx.employee.findUniqueOrThrow({ where: { id: person.id }, include: withAccess }), dept);
        await run(tx, actor, access.ops);
        await tx.notification.create({ data: { employeeId: person.id, text: [`You've moved to ${dept.name}.`, ...access.told].join(" ").slice(0, 1000) } });
      }
    }
    const moved = p.managers.filter((m) => !m.person.isNew).map((m) => m.person.id);
    if (moved.length) await run(tx, actor, await followManager(tx, moved));

    // This file is the newest word on everyone in it, so its problems replace the earlier ones.
    await tx.fixItem.deleteMany({ where: { upload: "PEOPLE", kind: "ROW" } });
    for (const part of inParts(p.inFile.filter((id) => !newIds.has(id)))) await tx.fixItem.deleteMany({ where: { upload: "PEOPLE", kind: "MANAGER", employeeId: { in: part } } });
    for (const part of inParts(p.fixes)) await tx.fixItem.createMany({ data: part.map((f) => ({ upload: "PEOPLE", kind: f.kind, line: f.line, about: f.about, written: f.written, problem: f.problem, employeeId: f.employeeId ? idOf(f.employeeId) : null })) });

    return {
      message: `Brought in ${p.added.length} new ${p.added.length === 1 ? "person" : "people"} and updated ${p.updates.length}.${p.fixes.length ? ` ${p.fixes.length} thing(s) to fix.` : ""}`,
      record: { file: input.fileName, rows: input.rows.length, added: p.added.map((a) => a.email), changed: p.updates.map((u) => `${u.person.email}: ${u.said.join("; ")}`), managers: p.promoted.map((x) => x.email), toFix: p.fixes.length, notInFile: p.missing },
    };
  });

/** What the page shows. The plan itself, with everyone's details, stays on the server. */
export async function previewPeople(actor: CurrentUser, input: Input): Promise<Preview> {
  return publicPart(await planPeople(dbFor(actor.org.id), actor, input));
}
