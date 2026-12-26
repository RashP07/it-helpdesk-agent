"use client";

import { useState } from "react";
import { PencilSimpleIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { AlertDialog, AlertDialogClose, Button, Dialog, DialogClose, Field, IconButton, Input, Select } from "@/components";
import { DEVICE_TYPE_NAME, DEVICE_TYPES, type DeviceType } from "@/lib/domain";
import type { PersonOption } from "../people/actions";
import { PersonPicker } from "../person-picker";
import { removeOneDevice, saveOneDevice } from "../upload/actions";
import { useRun } from "../use-run";

type Device = { id: string; serial: string; model: string; type: DeviceType; owner: PersonOption | null; purchased: string; warranty: string };
const EMPTY: Omit<Device, "id"> = { serial: "", model: "", type: "LAPTOP", owner: null, purchased: "", warranty: "" };

export function DeviceDialog({ device }: { device?: Device }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<Omit<Device, "id">>(device ?? EMPTY);
  const { pending, run } = useRun();
  const save = () =>
    run(() => saveOneDevice({ id: device?.id ?? null, serial: v.serial, model: v.model, type: v.type, ownerId: v.owner?.value ?? null, purchased: v.purchased || null, warranty: v.warranty || null }), () => setOpen(false));
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => { setOpen(o); if (o) setV(device ?? EMPTY); }}
      trigger={device ? <IconButton size="sm" label={`Edit ${device.serial}`} icon={<PencilSimpleIcon />} /> : <Button variant="primary" icon={<PlusIcon />}>Add a device</Button>}
      title={device ? `Edit ${device.serial}` : "Add a device"}
      description="Leave a date empty if you don't know it. The agent then says so."
      footer={<><DialogClose render={<Button variant="ghost">Cancel</Button>} /><Button variant="primary" disabled={pending || !v.serial.trim() || !v.model.trim()} onClick={save}>{device ? "Save" : "Add"}</Button></>}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Serial number"><Input value={v.serial} onChange={(e) => setV({ ...v, serial: e.target.value })} maxLength={80} autoComplete="off" /></Field>
        <Field label="Model"><Input value={v.model} onChange={(e) => setV({ ...v, model: e.target.value })} maxLength={100} autoComplete="off" /></Field>
        <Select label="Type" value={v.type} onValueChange={(type) => setV({ ...v, type })} groups={[{ options: DEVICE_TYPES.map((t) => ({ value: t, label: DEVICE_TYPE_NAME[t] })) }]} />
        <PersonPicker label="Who has it" value={v.owner} onChange={(owner) => setV({ ...v, owner })} placeholder="Nobody" coming />
        <Field label="Bought on" optional><Input type="date" value={v.purchased} onChange={(e) => setV({ ...v, purchased: e.target.value })} /></Field>
        <Field label="Warranty ends" optional><Input type="date" value={v.warranty} onChange={(e) => setV({ ...v, warranty: e.target.value })} /></Field>
      </div>
    </Dialog>
  );
}

export function RemoveDevice({ id, name }: { id: string; name: string }) {
  const [open, setOpen] = useState(false);
  const { pending, run } = useRun();
  return (
    <AlertDialog
      open={open} onOpenChange={setOpen}
      trigger={<IconButton size="sm" label={`Remove ${name}`} icon={<TrashIcon />} />}
      title={`Remove ${name}?`} description="It disappears from the list for good. The audit log keeps a note of it."
      footer={<><AlertDialogClose render={<Button variant="ghost">Keep device</Button>} /><Button variant="danger" disabled={pending} onClick={() => run(() => removeOneDevice(id), () => setOpen(false))}>Remove device</Button></>}
    />
  );
}
