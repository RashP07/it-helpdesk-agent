// Shared by the proxy and the server code. Keep this file free of server-only imports.
export const SESSION_COOKIE = "helpdesk_session";
/** A working day. */
export const SESSION_TTL_SECONDS = 60 * 60 * 8;
/** With "keep me signed in". Admins still sign in every working day. */
export const STAY_DAYS = 14;
/** Between asking for a code and typing it. */
export const CODE_COOKIE = "helpdesk_code";
/** Which emails signed in with this browser before. It only gives them their own allowance of codes. */
export const KNOWN_COOKIE = "helpdesk_known";
/** While someone is away at Google or Microsoft. */
export const HANDSHAKE_COOKIE = "helpdesk_handshake";
/** Between proving who they are and choosing their company, or naming a new one. */
export const NEW_COMPANY_COOKIE = "helpdesk_new_company";
