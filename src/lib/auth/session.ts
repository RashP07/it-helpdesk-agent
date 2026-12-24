import "server-only";
import { cookies } from "next/headers";
import { io } from "next/cache";
import { sealData, unsealData } from "iron-session";
import { SESSION_COOKIE, SESSION_TTL_SECONDS } from "./cookie";

/**
 * The cookie holds only who is signed in. Role, department and manager are read from the
 * database on every request, so a role change (e.g. promotion to team lead) applies at once.
 */
export type SessionData = { employeeId?: string };

function secret() {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) throw new Error("AUTH_SECRET must be set to 32+ characters in .env.");
  return s;
}

export async function readSession(): Promise<SessionData> {
  const value = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!value) return {};
  // Checking expiry reads the clock: tell Next.js this is request-time work.
  await io();
  // An expired or tampered cookie unseals to {}.
  return unsealData<SessionData>(value, { password: secret(), ttl: SESSION_TTL_SECONDS });
}

export async function writeSession(data: SessionData) {
  const sealed = await sealData(data, { password: secret(), ttl: SESSION_TTL_SECONDS });
  (await cookies()).set(SESSION_COOKIE, sealed, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export async function clearSession() {
  (await cookies()).delete(SESSION_COOKIE);
}
