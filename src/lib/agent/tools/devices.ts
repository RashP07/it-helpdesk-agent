import { z } from "zod";
import { dbFor } from "@/lib/db";
import { defineTool } from "../types";
import { quote } from "./helpers";

export const checkMyDevices = defineTool({
  name: "check_my_devices",
  description: "List the signed-in employee's company devices with model, serial number and warranty status.",
  input: z.object({}),
  async run(_input, { user }) {
    const devices = await dbFor(user.org.id).device.findMany({ where: { ownerId: user.id }, orderBy: { type: "asc" } });
    const now = Date.now();
    const rows = devices.map((d) => {
      const days = d.warrantyEndsAt && Math.ceil((d.warrantyEndsAt.getTime() - now) / 864e5);
      return {
        type: d.type,
        // Typed by an admin or read from an uploaded file: short, one line.
        model: quote(d.model, 80),
        serial: quote(d.serial, 40),
        warrantyEnds: d.warrantyEndsAt?.toISOString().slice(0, 10) ?? "not recorded",
        warranty: days === null ? "not known: the date isn't recorded. IT can check it, so offer a ticket" : days < 0 ? "expired" : days <= 90 ? `ends in ${days} days` : "active",
      };
    });
    return {
      outcome: "SUCCESS",
      message: rows.length
        ? `${rows.length} device(s) recorded for them. If they say something is missing, the list may be incomplete: offer a ticket.`
        : "No device is recorded for them. The company's list may be incomplete, so don't say they have none: say you can't see one, and offer a ticket so IT can check.",
      data: rows,
    };
  },
});
