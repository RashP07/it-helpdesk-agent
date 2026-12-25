"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input, Select, toast } from "@/components";
import type { Role } from "@/lib/domain";
import { PeoplePicker, PersonPicker } from "../person-picker";
import { moveEmployee, previewMove, type PersonOption, type Preview } from "./actions";
import type { FormOptions } from "./options";
import { PreviewBox } from "./preview";

export const ROLE_OPTIONS = [
  { value: "EMPLOYEE" as const, label: "Employee" },
  { value: "MANAGER" as const, label: "Manager", description: "Has a team and approves their requests" },
  { value: "IT_ADMIN" as const, label: "IT admin", description: "IT department only" },
];

type Person = { id: string; name: string; title: string; role: Role; departmentId: string; manager: PersonOption | null; location: string; reportIds: string[] };

export function MoveForm({ person, options }: { person: Person; options: FormOptions }) {
  const router = useRouter();
  const [title, setTitle] = useState(person.title);
  const [role, setRole] = useState<Role>(person.role);
  const [departmentId, setDepartmentId] = useState(person.departmentId);
  const [manager, setManager] = useState(person.manager);
  const [location, setLocation] = useState(person.location);
  const [newReports, setNewReports] = useState<PersonOption[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, start] = useTransition();

  // Any edit makes the old preview stale.
  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPreview(null); };

  const input = { employeeId: person.id, title, role, departmentId, location, managerId: manager?.value ?? null, newReportIds: role === "EMPLOYEE" ? [] : newReports.map((r) => r.value) };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Job title"><Input value={title} onChange={(e) => edit(setTitle)(e.target.value)} /></Field>
        <Select label="Role" value={role} onValueChange={edit(setRole)} groups={[{ options: ROLE_OPTIONS }]} />
        <Select label="Department" value={departmentId} onValueChange={edit(setDepartmentId)} groups={[{ options: options.departments }]} />
        <PersonPicker label="Manager" hint="Leave empty for no manager." value={manager} onChange={edit(setManager)} approversOnly exclude={[person.id]} />
        <Select label="Location" value={location} onValueChange={edit(setLocation)} groups={[{ options: options.offices }]} />
      </div>

      {role !== "EMPLOYEE" && (
        <PeoplePicker
          label={`Add people to ${person.name.split(" ")[0]}'s team`}
          hint="Optional."
          value={newReports}
          onChange={edit(setNewReports)}
          departmentId={departmentId}
          exclude={[person.id, ...person.reportIds, ...(manager ? [manager.value] : [])].slice(0, 200)}
        />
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
              if (r.ok) { setPreview(null); setNewReports([]); router.refresh(); }
            })
          }
        >
          Make these changes
        </Button>
      </div>
    </div>
  );
}
