"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input, Select, toast } from "@/components";
import type { Role } from "@/lib/domain";
import { PersonPicker } from "../person-picker";
import { joinEmployee, previewJoin, type PersonOption, type Preview } from "./actions";
import { ROLE_OPTIONS } from "./move-form";
import type { FormOptions } from "./options";
import { PreviewBox } from "./preview";

type Before = { id: string; name: string; email: string; title: string; departmentId: string; location: string };

/** A new joiner, or someone coming back (`rejoin`): then the same record is used again. */
export function JoinForm({ options, rejoin }: { options: FormOptions; rejoin?: Before }) {
  const router = useRouter();
  const [name, setName] = useState(rejoin?.name ?? "");
  const [email, setEmail] = useState(rejoin?.email ?? "");
  const [title, setTitle] = useState(rejoin?.title ?? "");
  const [role, setRole] = useState<Role>("EMPLOYEE");
  const [departmentId, setDepartmentId] = useState(rejoin?.departmentId ?? options.departments[0]?.value ?? "");
  const [manager, setManager] = useState<PersonOption | null>(null);
  const [location, setLocation] = useState(options.offices.find((o) => o.value === rejoin?.location)?.value ?? options.offices[0]?.value ?? "");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, start] = useTransition();

  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPreview(null); };
  const input = { name, email, title, role, departmentId, managerId: manager?.value ?? null, location, rejoinId: rejoin?.id };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name"><Input value={name} onChange={(e) => edit(setName)(e.target.value)} /></Field>
        <Field label="Work email"><Input type="email" value={email} onChange={(e) => edit(setEmail)(e.target.value)} placeholder="name@company.com" /></Field>
        <Field label="Job title"><Input value={title} onChange={(e) => edit(setTitle)(e.target.value)} /></Field>
        <Select label="Role" value={role} onValueChange={edit(setRole)} groups={[{ options: ROLE_OPTIONS }]} />
        <Select label="Department" value={departmentId} onValueChange={edit(setDepartmentId)} groups={[{ options: options.departments }]} />
        <PersonPicker label="Manager" hint="Leave empty for no manager." value={manager} onChange={edit(setManager)} approversOnly />
        <Select label="Location" value={location} onValueChange={edit(setLocation)} groups={[{ options: options.offices }]} />
      </div>
      <PreviewBox preview={preview} />
      <div className="flex gap-2">
        <Button variant="secondary" disabled={pending} onClick={() => start(async () => setPreview(await previewJoin(input)))}>Preview</Button>
        <Button
          variant="primary"
          disabled={pending || !preview || preview.errors.length > 0}
          onClick={() =>
            start(async () => {
              const r = await joinEmployee(input);
              toast(r.ok ? rejoin ? `${name} is back` : `${name} has been added` : r.message, { tone: r.ok ? "success" : "danger" });
              if (r.ok && rejoin) router.refresh();
              else if (r.ok && r.employeeId) router.push(`/people/${r.employeeId}`);
            })
          }
        >
          {rejoin ? "Rejoin" : "Add"} {name.split(" ")[0] || "joiner"}
        </Button>
      </div>
    </div>
  );
}
