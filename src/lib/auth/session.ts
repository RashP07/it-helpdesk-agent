import "server-only";
import { cookies } from "next/headers";
import { io } from "next/cache";
import { sealData, unsealData } from "iron-session";
import type { Identity, SessionData } from "./accounts";
import { HANDSHAKE_COOKIE, NEW_COMPANY_COOKIE, SESSION_COOKIE, SESSION_TTL_SECONDS } from "./cookie";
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
export const writeSession = (s: SessionData) => write(SESSION_COOKIE, s, SESSION_TTL_SECONDS);
export const clearSession = () => clear(SESSION_COOKIE);

const TEN_MINUTES = 600;
export type Trip = { handshake: Handshake; intent: Intent };
export const writeTrip = (t: Trip) => write(HANDSHAKE_COOKIE, t, TEN_MINUTES);
/** Works once. */
export async function takeTrip() {
  const trip = await read<Trip>(HANDSHAKE_COOKIE, TEN_MINUTES);
  await clear(HANDSHAKE_COOKIE);
  return trip.handshake && trip.intent ? (trip as Trip) : null;
}

export const writeNewCompany = (identity: Identity) => write(NEW_COMPANY_COOKIE, identity, TEN_MINUTES * 3);
export const clearNewCompany = () => clear(NEW_COMPANY_COOKIE);
export async function readNewCompany() {
  const i = await read<Identity>(NEW_COMPANY_COOKIE, TEN_MINUTES * 3);
  return i.issuer && i.subject ? (i as Identity) : null;
}
