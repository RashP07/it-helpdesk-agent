// Shared by the sign-in, sign-up and invite pages.
import { GoogleLogoIcon, TestTubeIcon, WindowsLogoIcon } from "@phosphor-icons/react/dist/ssr";
import { Button, Callout, Field, Input } from "@/components";
import { REASONS } from "@/lib/auth/accounts";
import { continueWith, continueWithTestAccount } from "@/lib/auth/actions";
import { isReason } from "@/lib/auth/finish";
import { demoSignInOn } from "@/lib/auth/mode";
import { PROVIDERS, isConfigured, type Provider } from "@/lib/auth/oidc";
import type { Intent } from "@/lib/auth/session";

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

function Hidden({ intent }: { intent: Intent }) {
  return (
    <>
      <input type="hidden" name="kind" value={intent.kind} />
      {intent.kind === "invite" && <input type="hidden" name="token" value={intent.token} />}
    </>
  );
}

const ICONS: Record<Provider, React.ReactNode> = { google: <GoogleLogoIcon weight="bold" />, microsoft: <WindowsLogoIcon weight="fill" /> };

/** Google and Microsoft, and in development a test account that stands in for them. */
export function WaysIn({ intent, email }: { intent: Intent; email?: string }) {
  const dev = demoSignInOn();
  const all = Object.keys(PROVIDERS) as Provider[];
  const shown = dev ? all : all.filter(isConfigured);
  return (
    <div className="flex flex-col gap-6">
      {shown.length === 0 && <Callout tone="warning" title="Sign-in isn't set up yet">Add the Google or Microsoft keys to this app&apos;s settings.</Callout>}
      <div className="flex flex-col gap-2">
        {shown.map((p) => (
          <form key={p} action={continueWith}>
            <Hidden intent={intent} />
            <input type="hidden" name="provider" value={p} />
            <Button type="submit" variant="secondary" icon={ICONS[p]} disabled={!isConfigured(p)} className="w-full">
              {isConfigured(p) ? `Continue with ${PROVIDERS[p].label}` : `${PROVIDERS[p].label} (not connected yet)`}
            </Button>
          </form>
        ))}
      </div>
      {dev && (
        <form action={continueWithTestAccount} className="flex flex-col gap-3 border-t border-dashed border-line-strong pt-5">
          <Hidden intent={intent} />
          <Field label="Test account email" hint="Stands in for Google while you develop. It doesn't exist in the live app.">
            <Input name="email" type="email" required defaultValue={email} placeholder="you@company.com" autoComplete="off" />
          </Field>
          <Button type="submit" variant="secondary" icon={<TestTubeIcon />}>Continue with a test account</Button>
        </form>
      )}
    </div>
  );
}
