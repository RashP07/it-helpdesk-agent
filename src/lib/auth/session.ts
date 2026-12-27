import "server-only";
import { cookies } from "next/headers";
import { io } from "next/cache";
import { sealData, unsealData } from "iron-session";
import type { Identity, SessionData } from "./accounts";
import { RESEND_SECONDS, emailMark } from "./codes";
import { CODE_COOKIE, HANDSHAKE_COOKIE, KNOWN_COOKIE, NEW_COMPANY_COOKIE, SESSION_COOKIE, SESSION_TTL_SECONDS, STAY_DAYS } from "./cookie";
import { demoSignInOn } from "./mode";
import type { Handshake } from "./oidc";

/** What someone set out to do before going to the provider. */
export type Intent = { kind: "login" } | { kind: "signup" } | { kind: "invite"; token: string };

function secret() {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) throw new Error("AUTH_SECRET must be set to 32+ characters in .env.");
  return s;
}

/** Encrypted cookies that expire. `kind` stops one being passed off as another. */
async function read<T extends object>(name: string, ttl: number): Promise<Partial<T>> {
  const value = (await cookies()).get(name)?.value;
  if (!value) return {};
  // Checking expiry reads the clock: tell Next.js this is request-time work.
  await io();
  // An expired or tampered cookie unseals to {}.
  const data = await unsealData<{ kind?: string; value?: T }>(value, { password: secret(), ttl });
  return data.kind === name && data.value ? data.value : {};
}

async function write(name: string, value: object, ttl: number) {
  const sealed = await sealData({ kind: name, value }, { password: secret(), ttl });
  (await cookies()).set(name, sealed, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ttl,
  });
}

async function clear(name: string) {
  (await cookies()).delete(name);
}

/**
 * The session holds only who is signed in. Role, department and manager are read from the
 * database on every request, so a role change (e.g. promotion to team lead) applies at once.
 */
export const readSession = () => read<SessionData>(SESSION_COOKIE, SESSION_TTL_SECONDS);
/** `stay`: keep them signed in on this computer. Their account, job and rights are still checked on every request. */
export const writeSession = (s: SessionData, stay = false) => write(SESSION_COOKIE, { ...s, at: Date.now() }, stay ? STAY_DAYS * DAY : SESSION_TTL_SECONDS);
export const clearSession = () => clear(SESSION_COOKIE);

const DAY = 60 * 60 * 24;
const TEN_MINUTES = 600;

/** A code on its way. `shown` holds the code itself, only in development, where no email is really sent. */
export type CodeTrip = { id: string; email: string; intent: Intent; sentAt: number; shown?: string };
export const writeCodeTrip = ({ shown, ...t }: CodeTrip) => write(CODE_COOKIE, demoSignInOn() && shown ? { ...t, shown } : t, TEN_MINUTES * 3);
/** Seconds until this browser may ask for another code. */
export const waitFor = (t: CodeTrip) => Math.max(0, Math.ceil(RESEND_SECONDS - (Date.now() - t.sentAt) / 1000));
export const clearCodeTrip = () => clear(CODE_COOKIE);
export async function readCodeTrip() {
  const t = await read<CodeTrip>(CODE_COOKIE, TEN_MINUTES * 3);
  return t.id && t.email && t.intent ? (t as CodeTrip) : null;
}

const readKnown = async () => (await read<{ marks: string[] }>(KNOWN_COOKIE, 90 * DAY)).marks ?? [];
export const isKnownBrowser = async (email: string) => (await readKnown()).includes(emailMark(email));
export async function rememberBrowser(email: string) {
  const mark = emailMark(email);
  await write(KNOWN_COOKIE, { marks: [mark, ...(await readKnown()).filter((m) => m !== mark)].slice(0, 5) }, 90 * DAY);
}

export type Trip = { handshake: Handshake; intent: Intent };
export const writeTrip = (t: Trip) => write(HANDSHAKE_COOKIE, t, TEN_MINUTES);
/** Works once. */
export async function takeTrip() {
  const trip = await read<Trip>(HANDSHAKE_COOKIE, TEN_MINUTES);
  await clear(HANDSHAKE_COOKIE);
  return trip.handshake && trip.intent ? (trip as Trip) : null;
}

/** Someone who proved who they are and has yet to choose or create their company. */
export type Newcomer = Identity & { stay?: boolean };
export const writeNewCompany = (identity: Newcomer) => write(NEW_COMPANY_COOKIE, identity, TEN_MINUTES * 3);
export const clearNewCompany = () => clear(NEW_COMPANY_COOKIE);
export async function readNewCompany() {
  const i = await read<Newcomer>(NEW_COMPANY_COOKIE, TEN_MINUTES * 3);
  return i.issuer && i.subject ? (i as Newcomer) : null;
}
