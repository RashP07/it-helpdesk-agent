// Shared by the sign-in, sign-up and invite pages.
import { GoogleLogoIcon, WindowsLogoIcon } from "@phosphor-icons/react/dist/ssr";
import { Button, Callout } from "@/components";
import { REASONS } from "@/lib/auth/accounts";
import { continueWith } from "@/lib/auth/actions";
import { isReason } from "@/lib/auth/finish";
import { PROVIDERS, isConfigured, type Provider } from "@/lib/auth/oidc";
import type { Intent } from "@/lib/auth/session";
import { emailOn } from "@/lib/email";
import { EmailForm } from "./login/email-form";

export function AuthPage({ title, lead, children }: { title: string; lead: React.ReactNode; children: React.ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-6 px-6 py-12 md:py-20">
      <div className="flex flex-col gap-2">
        <p className="m-0 text-small text-ink-3">IT Helpdesk Agent</p>
        <h1 className="m-0 text-h1 font-heading">{title}</h1>
        <p className="m-0 text-ink-2">{lead}</p>
      </div>
      {children}
    </main>
  );
}

export function Problem({ error }: { error?: string }) {
  return isReason(error) ? <Callout tone="danger" title="That didn't work">{REASONS[error]}</Callout> : null;
}

export function Hidden({ intent }: { intent: Intent }) {
  return (
    <>
      <input type="hidden" name="kind" value={intent.kind} />
      {intent.kind === "invite" && <input type="hidden" name="token" value={intent.token} />}
    </>
  );
}

const ICONS: Record<Provider, React.ReactNode> = { google: <GoogleLogoIcon weight="bold" />, microsoft: <WindowsLogoIcon weight="fill" /> };

/** A code sent to their work email. Google and Microsoft appear only if someone filled in their keys. */
export function WaysIn({ intent, email }: { intent: Intent; email?: string }) {
  const others = (Object.keys(PROVIDERS) as Provider[]).filter(isConfigured);
  return (
    <div className="flex flex-col gap-6">
      {emailOn() ? (
        <EmailForm email={email}><Hidden intent={intent} /></EmailForm>
      ) : (
        others.length === 0 && <Callout tone="warning" title="Sign-in isn't set up yet">{REASONS.no_mail}</Callout>
      )}
      {others.length > 0 && (
        <div className="flex flex-col gap-2">
          {others.map((p) => (
            <form key={p} action={continueWith}>
              <Hidden intent={intent} />
              <input type="hidden" name="provider" value={p} />
              <Button type="submit" variant="secondary" icon={ICONS[p]} className="w-full">Continue with {PROVIDERS[p].label}</Button>
            </form>
          ))}
        </div>
      )}
    </div>
  );
}
