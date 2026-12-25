// The three lists a company can upload, their columns, and guessing which column in the file is which.

import { same } from "@/lib/text";
import type { Row } from "./read";

export const KINDS = ["people", "devices", "access"] as const;
export type Kind = (typeof KINDS)[number];

type Column = { id: string; label: string; required?: true; hint?: string; also: string[] };

/** `also`: other names seen in HR and laptop exports, best first. */
export const COLUMNS: Record<Kind, Column[]> = {
  people: [
    { id: "email", label: "Work email", required: true, also: ["work email", "email", "email address", "e mail", "official email", "company email", "business email", "office email", "user principal name", "upn", "mail"] },
    { id: "name", label: "Full name", hint: "Or use first and last name.", also: ["full name", "name", "employee name", "display name", "employee", "staff name"] },
    { id: "firstName", label: "First name", also: ["first name", "given name", "firstname", "forename"] },
    { id: "lastName", label: "Last name", also: ["last name", "surname", "family name", "lastname"] },
    { id: "number", label: "Employee number", hint: "Best way to recognise someone whose email changes.", also: ["employee number", "employee id", "emp id", "employee no", "emp no", "employee code", "emp code", "staff id", "staff number", "personnel number", "worker id", "id"] },
    { id: "title", label: "Job title", also: ["job title", "title", "designation", "position", "job"] },
    { id: "department", label: "Department", also: ["department", "dept", "department name", "team", "business unit", "function", "division"] },
    { id: "manager", label: "Manager", hint: "Their email or employee number.", also: ["manager email", "manager id", "manager number", "reporting manager email", "reporting manager id", "supervisor email", "manager", "reports to", "reporting manager", "line manager", "supervisor", "manager name", "reporting to"] },
    { id: "location", label: "Office", also: ["office", "office location", "work location", "location", "site", "branch", "city"] },
  ],
  devices: [
    { id: "serial", label: "Serial number", required: true, also: ["serial number", "serial", "serial no", "service tag", "s/n", "sn", "asset tag", "asset id"] },
    { id: "model", label: "Model", required: true, also: ["model", "model name", "device model", "device", "product", "description", "asset name", "device name"] },
    { id: "type", label: "Type", hint: "Laptop, monitor, phone, tablet or other.", also: ["type", "device type", "category", "asset type", "kind"] },
    { id: "owner", label: "Who has it", hint: "Their email or employee number. Leave empty for a spare.", also: ["owner email", "assigned to email", "user email", "employee email", "employee id", "employee number", "owner", "assigned to", "assigned user", "primary user", "user", "email", "employee", "employee name"] },
    { id: "purchased", label: "Bought on", also: ["purchase date", "purchased", "purchased on", "bought on", "date of purchase", "purchased at", "buy date"] },
    { id: "warranty", label: "Warranty ends", also: ["warranty ends", "warranty end", "warranty end date", "warranty expiry", "warranty until", "warranty expiration", "warranty", "warranty date"] },
  ],
  access: [
    { id: "person", label: "Person", required: true, hint: "Their email or employee number.", also: ["email", "work email", "user email", "email address", "employee email", "employee number", "employee id", "emp id", "user", "username", "person", "employee", "name", "full name"] },
    { id: "app", label: "App", required: true, hint: "One app, or several with commas between them.", also: ["app", "apps", "application", "applications", "app name", "software", "system", "tool", "license", "licence"] },
  ],
};

export type Mapping = Record<string, number | null>;

const tidy = (text: string) => same(text).replace(/[_\-./]+/g, " ").replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim();
/** Someone's private email or phone is never picked by itself. */
const PRIVATE = /personal|private|home|alternate|emergency/;

/** The best column in the file for each field. The person checks it before anything happens. */
export function guessMapping(kind: Kind, header: string[]): Mapping {
  const heads = header.map(tidy);
  const used = new Set<number>();
  const mapping: Mapping = {};
  for (const exact of [true, false]) {
    for (const c of COLUMNS[kind]) {
      if (mapping[c.id] != null) continue;
      mapping[c.id] = null;
      for (const name of c.also.map(tidy)) {
        // A short name such as "id" only counts when it's the whole heading.
        const i = heads.findIndex((h, at) => !used.has(at) && !PRIVATE.test(h) && (exact ? h === name : name.length > 4 && ` ${h} `.includes(` ${name} `)));
        if (i >= 0) { mapping[c.id] = i; used.add(i); break; }
      }
    }
  }
  return mapping;
}

/** What's missing before the list can be checked, or null. */
export function mappingProblem(kind: Kind, mapping: Mapping, columns: number) {
  const chosen = Object.values(mapping).filter((v): v is number => v != null);
  if (chosen.some((v) => v < 0 || v >= columns)) return "One of the chosen columns isn't in the file.";
  if (new Set(chosen).size !== chosen.length) return "The same column is chosen twice.";
  const missing = COLUMNS[kind].filter((c) => c.required && mapping[c.id] == null).map((c) => c.label);
  if (kind === "people" && mapping.name == null && mapping.firstName == null) missing.push("Full name");
  return missing.length ? `Choose the column for: ${missing.join(", ")}.` : null;
}

/** Reads one field of a row, or "" when that column wasn't chosen. */
export const reader = (mapping: Mapping) => (row: Row, field: string) => (mapping[field] == null ? "" : row.cells[mapping[field]!] ?? "");
