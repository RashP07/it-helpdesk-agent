// Which ways in are open. Both default to the safe answer in a live app.

/**
 * Demo sign-in (pick a person), and sign-in codes shown on the page instead of emailed. Only ever on in `next dev`.
 * A built app has NODE_ENV "production", so no setting can turn this on there.
 * Set DEMO_SIGN_IN=off to hide it in development too.
 */
export function demoSignInOn() {
  return process.env.NODE_ENV === "development" && process.env.DEMO_SIGN_IN !== "off";
}

/** May a stranger create a company? In a live app only if COMPANY_SIGNUP=on: every company can spend AI money. */
export function signUpOpen() {
  return process.env.COMPANY_SIGNUP ? process.env.COMPANY_SIGNUP === "on" : process.env.NODE_ENV !== "production";
}
