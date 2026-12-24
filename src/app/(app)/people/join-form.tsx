"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input, Select, toast } from "@/components";
import { LOCATIONS, type Location, type Role } from "@/lib/domain";
import { LOCATION_LABEL } from "../people";
import { joinEmployee, previewJoin, type Preview } from "./actions";
import { managerOptions, ROLE_OPTIONS } from "./move-form";
import type { FormOptions } from "./options";
import { PreviewBox } from "./preview";

export function JoinForm({ options }: { options: FormOptions }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [title, setTitle] = useState("");
  const [role, setRole] = useState<Role>("EMPLOYEE");
  const [departmentId, setDepartmentId] = useState(options.departments[0]?.id ?? "");
  const [managerId, setManagerId] = useState("none");
  const [location, setLocation] = useState<Location>("BANGALORE");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, start] = useTransition();

  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPreview(null); };
  const input = { name, email, title, role, departmentId, managerId: managerId === "none" ? null : managerId, location };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name"><Input value={name} onChange={(e) => edit(setName)(e.target.value)} /></Field>
        <Field label="Work email"><Input type="email" value={email} onChange={(e) => edit(setEmail)(e.target.value)} placeholder="name@acme.test" /></Field>
        <Field label="Job title"><Input value={title} onChange={(e) => edit(setTitle)(e.target.value)} /></Field>
        <Select label="Role" value={role} onValueChange={edit(setRole)} groups={[{ options: ROLE_OPTIONS }]} />
        <Select label="Department" value={departmentId} onValueChange={edit(setDepartmentId)} groups={[{ options: options.departments.map((d) => ({ value: d.id, label: d.name })) }]} />
        <Select label="Manager" value={managerId} onValueChange={edit(setManagerId)} groups={[{ options: managerOptions(options) }]} showMeta />
        <Select label="Location" value={location} onValueChange={edit(setLocation)} groups={[{ options: LOCATIONS.map((l) => ({ value: l, label: LOCATION_LABEL[l] })) }]} />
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
              toast(r.ok ? `${name} has been added` : r.message, { tone: r.ok ? "success" : "danger" });
              if (r.ok && r.employeeId) router.push(`/people/${r.employeeId}`);
            })
          }
        >
          Add {name.split(" ")[0] || "joiner"}
        </Button>
      </div>
    </div>
  );
}
