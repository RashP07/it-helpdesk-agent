// The My profile page: what the company has recorded about you, and telling IT that something in it is wrong.
// Always about the signed-in person. No id comes from the page, so nobody can open or report on someone else's.
//
// A planned last day isn't shown here: the app never tells someone about it, their company does.

import type { CurrentUser } from "@/lib/auth/load-user";
import { change, refuse, type Result } from "@/lib/change";
import { DAY_MS, sayDay, todayAt } from "@/lib/days";
import { dbFor } from "@/lib/db";
import { canOpenPage } from "@/lib/permissions";
import { WRONG, WRONG_MAX, type WrongAbout } from "@/lib/profile-reasons";
import { STILL_OPEN } from "@/lib/ticket-clock";
import { openTicket, ticketStatus } from "@/lib/tickets";
import { lines } from "@/lib/text";

export type Warranty = { text: string; tone: "ok" | "warning" | "neutral" };

/** The last day still counts. */
export function warrantyOf(endsAt: Date | null, today: Date): Warranty {
  if (!endsAt) return { text: "Warranty not known", tone: "neutral" };
  const left = Math.floor((+endsAt - +today) / DAY_MS);
  if (left < 0) return { text: `Warranty ended ${sayDay(endsAt)}`, tone: "neutral" };
  return left <= 90 ? { text: `Warranty ends ${sayDay(endsAt)}`, tone: "warning" } : { text: `Under warranty until ${sayDay(endsAt)}`, tone: "ok" };
}

/** Said to the person themselves, so without "they". */
const HOW: Record<string, string> = { AUTO_APPROVED: "You asked for it", BIRTHRIGHT: "Comes with your department", RECORDED: "You had it already" };
const howYouGotIt = (source: string) => (source.startsWith("APPROVAL:") ? "Your request was approved" : HOW[source] ?? "You had it from the start");

export async function myProfile(user: CurrentUser) {
  const db = dbFor(user.org.id);
  const [me, office, installs, today] = await Promise.all([
    db.employee.findUniqueOrThrow({
      where: { id: user.id },
      select: {
        employeeNumber: true,
        manager: { select: { name: true, email: true } },
        reports: { where: { active: true }, orderBy: [{ name: "asc" }, { id: "asc" }], take: 100, select: { name: true } },
        devices: { orderBy: [{ type: "asc" }, { model: "asc" }, { id: "asc" }], select: { id: true, model: true, serial: true, type: true, warrantyEndsAt: true } },
        grants: { orderBy: [{ app: { name: "asc" } }, { id: "asc" }], select: { source: true, app: { select: { id: true, name: true, description: true } } } },
      },
    }),
    db.office.findFirst({ where: { id: user.location }, select: { name: true } }),
    db.ticket.findMany({ where: { requesterId: user.id, installAppId: { not: null }, status: { in: STILL_OPEN } }, select: { installAppId: true, status: true, closedAs: true, pausedAt: true, number: true } }),
    todayAt(db, user.location),
  ]);
  return {
    employeeNumber: me.employeeNumber, office: office?.name ?? user.location, manager: me.manager, team: me.reports.map((r) => r.name),
    devices: me.devices.map((d) => ({ id: d.id, model: d.model, serial: d.serial, type: d.type, warranty: warrantyOf(d.warrantyEndsAt, today) })),
    apps: me.grants.map((g) => {
      const t = installs.find((i) => i.installAppId === g.app.id);
      return { id: g.app.id, name: g.app.name, description: g.app.description, how: howYouGotIt(g.source), install: t ? { text: ticketStatus(t).text, number: t.number } : null };
    }),
  };
}

// ---------------------------------------------------------------- "Something is wrong"

/** Opens one ticket for IT, with what's recorded now next to what the person says. Changes nothing else. */
export async function reportWrong(user: CurrentUser, input: { about: WrongAbout; text: string }): Promise<Result> {
  const p = await myProfile(user);
  // The action a ticket always has. What they typed stays out of the log.
  return change(user, "create_ticket", { from: "my-profile", about: input.about }, { notAllowed: canOpenPage(user, "profile") ? null : "You can't open this page." }, async (tx) => {
    const what = WRONG[input.about] ?? refuse("Choose what is wrong.");
    const said = lines(input.text);
    if (said.length < 5) refuse("Say what is wrong and what it should be.");
    if (said.length > WRONG_MAX) refuse(`Use at most ${WRONG_MAX} characters.`);
    // One at a time for each kind, so a second click or a second try doesn't give IT the same thing twice.
    const open = await tx.ticket.findFirst({ where: { requesterId: user.id, title: what.title, status: { in: STILL_OPEN } }, select: { number: true } });
    if (open) refuse(`IT is already looking at this: ticket #${open.number}. To add something, tell IT in the chat.`);

    const now = {
      DETAILS: `${user.name}, ${user.email}, ${user.title}, ${user.department.name}, ${p.office}, manager: ${p.manager?.name ?? "none"}`,
      DEVICE: p.devices.map((d) => `${d.model} (${d.serial})`).join(", ") || "no devices",
      APPS: p.apps.map((a) => a.name).join(", ") || "no apps",
    }[input.about];
    const careful = {
      DETAILS: "\n\nBefore changing an email, check with them in person or on a call: sign-in codes go to that address.",
      DEVICE: "",
      APPS: "\n\nAn app they never had goes through a normal request, not through this ticket.",
    }[input.about];
    const t = await openTicket(tx, { title: what.title, description: `${user.name} says on My profile:\n${said}\n\nRecorded now: ${now}.${careful}`, category: what.category, priority: "LOW", requesterId: user.id });
    return { message: `IT will check it. Follow ticket #${t.number} under My requests.`, about: { ticketId: t.id } };
  });
}
