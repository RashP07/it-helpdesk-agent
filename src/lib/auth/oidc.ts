// Talking to Google and Microsoft (OpenID Connect). The protocol itself is left to openid-client.
// This file proves which account someone holds. What that account may do is decided in accounts.ts.

import * as oidc from "openid-client";
import type { Identity } from "./accounts";

export const PROVIDERS = {
  google: { label: "Google", server: "https://accounts.google.com", id: "GOOGLE_CLIENT_ID", secret: "GOOGLE_CLIENT_SECRET" },
  // "organizations": work and school accounts from any company, not personal ones.
  microsoft: { label: "Microsoft", server: "https://login.microsoftonline.com/organizations/v2.0", id: "MICROSOFT_CLIENT_ID", secret: "MICROSOFT_CLIENT_SECRET" },
} as const;
export type Provider = keyof typeof PROVIDERS;
export const isProvider = (p: unknown): p is Provider => typeof p === "string" && Object.hasOwn(PROVIDERS, p);

/** Set up only when both of its keys are filled in. */
export const isConfigured = (p: Provider) => Boolean(process.env[PROVIDERS[p].id] && process.env[PROVIDERS[p].secret]);

/**
 * This app's own address, which the provider sends people back to. A live app must say what it is
 * (APP_URL); only in development is it taken from the request.
 */
export function appUrl(host: string | null) {
  const set = process.env.APP_URL?.replace(/\/+$/, "");
  if (set) return set;
  if (process.env.NODE_ENV === "production") throw new Error("Set APP_URL in .env to this app's address, e.g. https://help.example.com");
  return `http://${host ?? "localhost:3000"}`;
}

const configs = new Map<Provider, Promise<oidc.Configuration>>();

function configFor(p: Provider) {
  let config = configs.get(p);
  if (!config) {
    const { server, id, secret } = PROVIDERS[p];
    config = oidc.discovery(new URL(server), process.env[id]!, undefined, oidc.ClientSecretPost(process.env[secret]!)).then((c) => {
      oidc.enableNonRepudiationChecks(c); // also check the provider's signature on every sign-in
      return c;
    });
    configs.set(p, config);
    config.catch(() => configs.delete(p)); // a failed lookup is tried again next time
  }
  return config;
}

/** The secrets that tie the provider's answer to the browser that asked. Kept in an encrypted cookie. */
export type Handshake = { provider: Provider; state: string; nonce: string; verifier: string };

const callback = (p: Provider, base: string) => `${base}/api/auth/callback/${p}`;

export async function beginSignIn(provider: Provider, base: string): Promise<{ url: string; handshake: Handshake }> {
  const handshake = { provider, state: oidc.randomState(), nonce: oidc.randomNonce(), verifier: oidc.randomPKCECodeVerifier() };
  const url = oidc.buildAuthorizationUrl(await configFor(provider), {
    redirect_uri: callback(provider, base),
    scope: "openid email profile",
    prompt: "select_account",
    state: handshake.state,
    nonce: handshake.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(handshake.verifier),
    code_challenge_method: "S256",
  });
  return { url: url.href, handshake };
}

/** Swaps the provider's answer for an identity. Throws if anything about it is wrong. */
export async function completeSignIn(h: Handshake, search: string, base: string): Promise<Identity> {
  const tokens = await oidc.authorizationCodeGrant(await configFor(h.provider), new URL(callback(h.provider, base) + search), {
    pkceCodeVerifier: h.verifier,
    expectedState: h.state,
    expectedNonce: h.nonce,
    idTokenExpected: true,
  });
  const c = tokens.claims()!;
  const email = c.email ?? (h.provider === "microsoft" ? c.preferred_username : undefined);
  if (typeof email !== "string" || !email.includes("@")) throw new Error("The account has no email address.");
  return {
    issuer: c.iss,
    subject: c.sub,
    email,
    emailVerified: h.provider === "google" && c.email_verified === true,
    name: typeof c.name === "string" ? c.name : "",
  };
}
