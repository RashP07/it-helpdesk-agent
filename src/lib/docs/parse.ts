// Turns a help document (markdown with a small front matter) into searchable sections.

import { ROLES, type Role } from "@/lib/domain";

export type DocSection = { section: string; content: string };
export type ParsedDoc = { slug: string; title: string; roles: "all" | Role[]; sections: DocSection[] };

export function parseDoc(slug: string, raw: string): ParsedDoc {
  const text = raw.replace(/\r\n/g, "\n");
  const match = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) throw new Error(`${slug}: missing front matter (--- title / roles ---).`);
  const meta = Object.fromEntries(
    match[1].split("\n").map((line) => {
      const i = line.indexOf(":");
      return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
    }),
  );
  if (!meta.title) throw new Error(`${slug}: front matter needs a title.`);

  let roles: ParsedDoc["roles"] = "all";
  if (meta.roles && meta.roles !== "all") {
    const list = meta.roles.split(",").map((r: string) => r.trim());
    const bad = list.filter((r: string) => !(ROLES as readonly string[]).includes(r));
    if (bad.length) throw new Error(`${slug}: unknown role(s) ${bad.join(", ")}.`);
    roles = list as Role[];
  } else if (!meta.roles) {
    throw new Error(`${slug}: front matter needs roles (all, or e.g. MANAGER, IT_ADMIN).`);
  }

  return { slug, title: meta.title, roles, sections: sectionsOf(match[2]) };
}

/** Longer sections are cut between paragraphs: a search result has to fit in what the model reads. */
const LONG = 1500;
function pieces(text: string): string[] {
  if (text.length <= LONG) return [text];
  const out: string[] = [];
  let now = "";
  for (const part of text.split(/\n\s*\n/).flatMap((p) => (p.length <= LONG ? [p] : p.match(/[\s\S]{1,1500}(?:\s|$)|[\s\S]{1,1500}/g)!))) {
    if (now && now.length + part.length > LONG) { out.push(now.trim()); now = ""; }
    now += `${part}\n\n`;
  }
  return [...out, now.trim()].filter(Boolean);
}

/** One section per "## heading". Text before the first heading is an "Overview". */
export function sectionsOf(body: string): DocSection[] {
  const sections: DocSection[] = [];
  let current: DocSection = { section: "Overview", content: "" };
  const finish = () => { for (const content of current.content.trim() ? pieces(current.content.trim()) : []) sections.push({ section: current.section, content }); };
  for (const line of body.replace(/\r\n/g, "\n").split("\n")) {
    const heading = line.match(/^##\s+(.*)$/);
    if (heading) {
      finish();
      current = { section: heading[1].trim(), content: "" };
    } else {
      current.content += line + "\n";
    }
  }
  finish();
  return sections;
}

/** The text that gets embedded: the title and heading give each section its context. */
export function embeddingText(doc: Pick<ParsedDoc, "title">, s: DocSection) {
  return `${doc.title} - ${s.section}\n${s.content}`;
}

export function canReadDoc(roles: string, role: Role) {
  return roles === "all" || roles.split(",").includes(role);
}
