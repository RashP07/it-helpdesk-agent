"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, CheckboxChoice, Field, Input, Select, toast } from "@/components";
import { LOCATIONS, type Location, type Role } from "@/lib/domain";
import { LOCATION_LABEL } from "../people";
import { moveEmployee, previewMove, type Preview } from "./actions";
import type { FormOptions } from "./options";
import { PreviewBox } from "./preview";

const NONE = "none";
export const ROLE_OPTIONS = [
  { value: "EMPLOYEE" as const, label: "Employee" },
  { value: "MANAGER" as const, label: "Manager", description: "Has a team and approves their requests" },
  { value: "IT_ADMIN" as const, label: "IT admin", description: "IT department only" },
];

type Person = { id: string; name: string; title: string; role: Role; departmentId: string; managerId: string | null; location: Location; reportIds: string[] };

export function managerOptions(options: FormOptions, excludeId?: string) {
  return [
    { value: NONE, label: "No manager" },
    ...options.people
      .filter((p) => (p.role === "MANAGER" || p.role === "IT_ADMIN") && p.id !== excludeId)
      .map((p) => ({ value: p.id, label: p.name, meta: options.departments.find((d) => d.id === p.departmentId)?.name })),
  ];
}

export function MoveForm({ person, options }: { person: Person; options: FormOptions }) {
  const router = useRouter();
  const [title, setTitle] = useState(person.title);
  const [role, setRole] = useState<Role>(person.role);
  const [departmentId, setDepartmentId] = useState(person.departmentId);
  const [managerId, setManagerId] = useState(person.managerId ?? NONE);
  const [location, setLocation] = useState<Location>(person.location);
  const [newReportIds, setNewReportIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, start] = useTransition();

  // Any edit makes the old preview stale.
  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPreview(null); };

  // People who could join this person's team: in the chosen department, not already in it.
  const candidates = useMemo(
    () => options.people.filter((p) => p.departmentId === departmentId && p.id !== person.id && p.managerId !== person.id && p.id !== managerId && p.role === "EMPLOYEE"),
    [options.people, departmentId, person.id, managerId],
  );
  const input = { employeeId: person.id, title, role, departmentId, location, managerId: managerId === NONE ? null : managerId, newReportIds: role === "EMPLOYEE" ? [] : newReportIds };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Job title"><Input value={title} onChange={(e) => edit(setTitle)(e.target.value)} /></Field>
        <Select label="Role" value={role} onValueChange={edit(setRole)} groups={[{ options: ROLE_OPTIONS }]} />
        <Select label="Department" value={departmentId} onValueChange={edit(setDepartmentId)} groups={[{ options: options.departments.map((d) => ({ value: d.id, label: d.name })) }]} />
        <Select label="Manager" value={managerId} onValueChange={edit(setManagerId)} groups={[{ options: managerOptions(options, person.id) }]} showMeta />
        <Select label="Location" value={location} onValueChange={edit(setLocation)} groups={[{ options: LOCATIONS.map((l) => ({ value: l, label: LOCATION_LABEL[l] })) }]} />
      </div>

      {role !== "EMPLOYEE" && candidates.length > 0 && (
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
          <legend className="mb-1 text-small font-heading">Add people to {person.name.split(" ")[0]}&apos;s team <span className="font-normal text-ink-3">(optional)</span></legend>
          <div className="max-h-56 overflow-y-auto rounded-control border border-line p-1">
            {candidates.map((c) => (
              <CheckboxChoice
                key={c.id}
                label={c.name}
                description={c.title}
                checked={newReportIds.includes(c.id)}
                onCheckedChange={(on) => edit(setNewReportIds)(on ? [...newReportIds, c.id] : newReportIds.filter((x) => x !== c.id))}
              />
            ))}
          </div>
        </fieldset>
      )}

      <PreviewBox preview={preview} />
      <div className="flex gap-2">
        <Button variant="secondary" disabled={pending} onClick={() => start(async () => setPreview(await previewMove(input)))}>
          Preview changes
        </Button>
        <Button
          variant="primary"
          disabled={pending || !preview || preview.errors.length > 0 || preview.changes[0] === "Nothing changes."}
          onClick={() =>
            start(async () => {
              const r = await moveEmployee(input);
              toast(r.ok ? `Updated ${person.name}` : r.message, { tone: r.ok ? "success" : "danger", description: r.ok ? `${r.changes.length} change(s) made` : undefined });
              if (r.ok) { setPreview(null); setNewReportIds([]); router.refresh(); }
            })
          }
        >
          Make these changes
        </Button>
      </div>
    </div>
  );
}
