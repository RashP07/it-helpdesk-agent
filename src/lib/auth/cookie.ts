// Shared by the proxy and the server code. Keep this file free of server-only imports.
export const SESSION_COOKIE = "helpdesk_session";
/** A working day. */
export const SESSION_TTL_SECONDS = 60 * 60 * 8;
/** While someone is away at Google or Microsoft. */
export const HANDSHAKE_COOKIE = "helpdesk_handshake";
/** Between proving who they are and naming their new company. */
export const NEW_COMPANY_COOKIE = "helpdesk_new_company";
