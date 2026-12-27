// Why someone couldn't come in, in words for them. Safe to use in the browser.

export const REASONS = {
  no_account: "This account isn't connected to anyone yet. Open the invite link from your company's admin, or create a company.",
  bad_invite: "This invite link has expired, was already used, or was replaced by a newer one. You may not need it: sign in with your work email.",
  wrong_email: "That account's email doesn't match the invite. Sign in with the email address the invite is for.",
  unverified: "Google hasn't verified this account's email address. Verify it with Google, then try again.",
  wrong_tenant: "That Microsoft account belongs to a different organisation from the rest of your company.",
  account_taken: "That account is already connected to someone else. Use a different account.",
  bad_email: "Enter your full work email, like you@company.com.",
  code_wrong: "That code isn't right. Check the newest email and try again.",
  code_expired: "That code no longer works. Ask for a new one.",
  too_many_codes: "Too many codes were asked for. Please try again later.",
  too_soon: "Wait a minute before you ask for another code.",
  mail_failed: "We couldn't send the email. Please try again in a few minutes.",
  no_mail: "This app can't send emails yet, so nobody can sign in with a code.",
  not_on_list: "That company no longer has you on its list. Ask your IT team.",
  too_many_companies: "You've already created 3 companies with this email.",
  signup_closed: "Creating a new company is turned off here.",
  sign_in_failed: "The sign-in didn't finish. Please try again.",
  not_connected: "This way of signing in isn't set up yet.",
  invalid: "That person can't be signed in.",
} as const;
export type Reason = keyof typeof REASONS;
