import { z } from "zod";
import { dbFor } from "@/lib/db";
import { defineTool } from "../types";

export const checkMyDevices = defineTool({
  name: "check_my_devices",
  description: "List the signed-in employee's company devices with model, serial number and warranty status.",
  input: z.object({}),
  async run(_input, { user }) {
    const devices = await dbFor(user.org.id).device.findMany({ where: { ownerId: user.id }, orderBy: { type: "asc" } });
    const now = Date.now();
    const rows = devices.map((d) => {
      const days = Math.ceil((d.warrantyEndsAt.getTime() - now) / 864e5);
      return {
        type: d.type,
        model: d.model,
        serial: d.serial,
        warrantyEnds: d.warrantyEndsAt.toISOString().slice(0, 10),
        warranty: days < 0 ? "expired" : days <= 90 ? `ends in ${days} days` : "active",
      };
    });
    return { outcome: "SUCCESS", message: rows.length ? `${rows.length} device(s).` : "No devices registered to you.", data: rows };
  },
});
