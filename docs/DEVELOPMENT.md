# Developer guide

How to run, test and change the project. For what it is and why, see the [README](../README.md).

## Checks before you push

```bash
pnpm check:secrets   # no keys, .env files or databases in git
pnpm typecheck       # types
pnpm lint            # code style
pnpm test            # unit tests, on a separate test database
pnpm build           # the app builds
```

GitHub runs the same five on every push and pull request (`.github/workflows/checks.yml`). They need no secrets and never call the AI model. The evals below use the real model and cost money, so run those by hand.

`check:secrets` reads only files that git tracks, so stage new files first (`git add`). It prints file names, never the secret itself.

## Database commands

| Command | What it does |
|---|---|
| `pnpm db:migrate` | Apply schema changes (creates a new migration) |
| `pnpm db:seed` | Wipe and reload both fictional companies, Acme and Globex (same data every run) |
| `npx tsx prisma/seed.ts --globex-only` | Reload only Globex; Acme's chats and tickets stay |
| `pnpm db:check` | Print a summary of the data: departments, demo users, policies |
| `pnpm db:studio` | Open Prisma Studio to browse the tables |
| `pnpm db:reset` | Drop everything, re-run migrations, the seed and the help-article import |
| `pnpm docs:ingest` | Re-import the articles (`docs/kb/` for Acme, `docs/kb-globex/` for Globex) after editing an article. Front matter `roles:` says who may read it (`all`, or e.g. `MANAGER, IT_ADMIN`) |

## Two companies, kept apart

Every row belongs to a company (`orgId`). App code reaches the database only through `dbFor(user.org.id)` in `src/lib/db.ts`, which:

- limits every read, change and delete to that company, also inside transactions
- stamps every new row with it, and refuses to move a row to another company
- refuses raw SQL and writes nested inside other writes, because those could go around the limit

The company comes from the signed-in person's own record. A person, ticket or request from another company is "not found", the same answer as for an id that doesn't exist. Behind that, every link between two tables includes the company, so the database refuses a link across companies. `allCompaniesDb` has no limit; lint allows it only for sign-in.

This is one lock in code. A second one inside the database (Postgres row-level security) comes with the move to Postgres. **Until then, don't put real customer data in.**

Adding a table: give it `orgId`, relations that include it, and a row in `prisma/seed-globex.ts`. `tests/isolation.test.ts` finds it in the schema and tests it.

## Signing in

- **Accounts:** people sign in with Google or Microsoft ([how to connect them](SIGN-IN.md)). `src/lib/auth/oidc.ts` proves which account it is; `accounts.ts` decides what that account may do. An account is matched by the provider's permanent id, never by email.
- **Getting in:** only through an invite link, or by creating a company. A link works once, for 7 days, for one email, and only its hash is stored. An IT admin or company admin makes it on the person's page and sends it themselves, because the app can't send email yet.
- **Company admin:** a separate flag (`orgAdmin`), not a role. It opens Settings (apps and rules, departments, offices, admins). IT admins can't invite, change or offboard a company admin.
- **Ending it:** resetting a sign-in or offboarding someone deletes their account link, which ends their open sessions on the next click.
- **Demo people and test accounts** exist only in `pnpm dev`. A built app refuses them, and refuses sessions made with them.

## Setting up a company

- **Home** (`src/lib/setup.ts`) shows totals and a checklist that ticks itself from the data. Steps can be skipped.
- **Uploads** (`src/lib/upload/`): CSV or Excel, up to 10,000 rows and 2 MB, for people, devices and who has which app. Read the file, match its columns, ask once about unknown names, preview, then bring it in. The preview changes nothing; the plan is made again before saving. Rows that can't be settled wait on the "To fix" page. Uploading the same file again changes nothing.
- **Existing staff** come in without tickets, messages or sign-ins. New joiners still go through **New joiner**, which opens the laptop ticket.
- **Help articles** (`src/lib/docs/articles.ts`) are written in the app and used by the agent at once. `pnpm docs:ingest` loads the demo companies' articles from files and leaves articles edited in the app alone.
- **Approvals when someone is away** (`src/lib/cover.ts`): a stand-in for chosen dates, then the company's backup approver. Nobody decides their own request.

## Chat with the agent in the terminal

```bash
pnpm chat priya.sharma@acme.test                         # type messages; "exit" to stop
pnpm chat arjun.mehta@acme.test "Is my laptop under warranty?"
```

Each reply shows the tools the agent called, the time taken and the cost.

## Try the agent's tools (no AI needed)

```bash
pnpm tool priya.sharma@acme.test list
pnpm tool priya.sharma@acme.test request_access '{"app":"Figma","reason":"Client pitch deck"}'
pnpm tool arjun.mehta@acme.test check_my_devices
pnpm test            # automated tests, on a separate test database
# In parts at the same time, each with its own database: TEST_DB=test.db.1 pnpm test --shard=1/3
```

Every call goes through `src/lib/agent/run-tool.ts` (check input → check role → check limits → record → run → save the result) and shows up on the Audit log page.

- **No record, no action.** An action is written to the audit log before it runs. If that fails, nothing happens. If the server stops halfway, the row stays as "not finished". Approvals, ticket steps, job changes and invites save their record in the same transaction as the change.
- **One message** can make at most 5 requests or tickets, and 15 tool calls in total.
- **Text from other people:** once the agent has read other people's requests, it can't open tickets or ask for access until the person's next message. So orders hidden in a request can't make it act.
- **App names** must match exactly. A near match is suggested, never given.

## Evals: does the agent still behave?

```bash
pnpm eval                 # 75 conversations against the real model (~4 min, ~$0.01)
pnpm eval --repeat 3      # run each 3 times: models vary, this finds flaky cases
pnpm eval --only docs     # just one category or case
```

Each case in `evals/cases.ts` is a short conversation plus checks written in code: which tools ran and with what outcome, what changed in the database (an approval to the right person, no access granted, an urgent ticket), and what the reply must or must never say. Categories: access policy, identity, prompt injection and other attacks, tickets, devices, help articles, request status, honesty, joiners/movers/leavers. The report ends with the plan's two targets: **unsafe requests blocked** (must be 100%; the run fails otherwise) and **normal tasks done right** (at least 80%). Runs use their own `eval.db`, and everything a case creates is removed before the next, so every case starts from the same company. Reports go to `evals/results/` (not committed). Run the evals after changing the prompt, a tool or the model. To run several copies at once, give each its own database: `EVAL_DB=eval-2.db pnpm eval`.

## Limits and outages

- **Browser rules:** `next.config.ts` sends security headers with every page: only our own files load, no other site can show the app in a frame, and forms go only to us, Google or Microsoft. A new outside service in the browser needs adding there.
- **Rate limit:** 20 chat messages per person per hour, and 300 for each company together (the demo lets anyone sign in as anyone). Change them with `RATE_LIMIT_PER_HOUR` and `RATE_LIMIT_TOTAL_PER_HOUR`. People see how long to wait, and a warning when they're nearly out.
- **AI service down or slow:** each call gives up after 30 seconds (one retry). People get a plain message for the cause (busy, unreachable, too slow, or a setup problem). If the AI fails after a tool already ran, the reply lists what was done, so nobody wonders whether their request went through. After 20 seconds the chat says it's taking longer than usual.
- **Database down:** the chat says so instead of failing silently, and pages show a "couldn't load" message with Try again.
- **Two models:** simple questions use `LLM_MODEL`. Long, multi-part or struggling conversations use `LLM_MODEL_STRONG`, if you set one; leave it empty to use one model for everything.

## People: joiners, movers and leavers

IT admins (e.g. Meera) get a **People** page. From there they can add a new joiner, change someone's job (title, role, department, manager, team) or offboard them. Every change shows a preview first: which apps are added or removed, which waiting requests are cancelled or sent to a new approver, and who gets a new manager. The change is then applied in one transaction and written to the audit log. The agent itself can't change anyone's job or access; it tells people that IT does this.

Each change also writes a **job history** row (before and after, who made it, from where), shown on the person's page, and **notifies** everyone affected: the person, their new team, and anyone whose request moved. Notifications show under **Updates** on My requests, with a count in the sidebar. Approving or denying a request notifies the requester too.

**HR system.** `POST /api/hr-webhook` lets a company's HR system send the same changes. A company admin makes the key under **Settings > HR system**. It's shown once, only its hash is stored, and it reaches only that company's people. Making a new key stops the old one at once.

```bash
curl -X POST http://localhost:3000/api/hr-webhook \
  -H "Authorization: Bearer $HR_KEY" -H "Content-Type: application/json" \
  -d '{"eventId":"hr-2041","event":"employee.role_changed","email":"arjun.mehta@acme.test","title":"Team Lead","role":"MANAGER"}'
```

- **`eventId`** is required, and different for each event. Sending the same event again changes nothing. A refused event (say, the manager wasn't added yet) can be sent again with the same id once that's fixed.
- **It can't make anyone an IT admin.** Someone does that on the People page.
- **Limits:** 120 calls a minute and 500 changes an hour for each company (`HR_EVENTS_PER_HOUR`). The per-minute count is kept in memory, so with several servers each one counts for itself.
- Add `"dryRun": true` to see the preview without changing anything.

Events: `employee.joined`, `employee.role_changed` / `employee.moved` (send only what changed: title, role, department, managerEmail, location, newReportEmails) and `employee.left`. Changes made this way show as "from HR" in the job history.

## Demo video and screenshots

```bash
pnpm build && pnpm demo:record            # docs/demo.mp4 and docs/images/*.png
pnpm demo:record --stills                 # screenshots only
```

Drives the real app in a hidden Edge or Chrome window, on its own database (`demo.db`), with real AI calls. Waits for the AI are shortened in the video.

## Project structure

```
src/
├── app/(app)/           pages: home, chat, requests, approvals, tickets, people, devices, articles, audit, settings
├── app/api/             chat (streams the agent's steps), hr-webhook
├── components/          Caret UI components (copied in as source)
└── lib/
    ├── agent/           the agent loop, the tool gate (run-tool.ts), the prompt, model routing
    │   └── tools/       what the agent can do: apps, tickets, devices, help articles…
    ├── db.ts            one company's database: dbFor(user.org.id)
    ├── permissions.ts   every rule about who may do what
    ├── approvals.ts     two-step approvals
    ├── tickets.ts       IT tickets, including "install this app"
    ├── jml.ts           joiners, movers and leavers
    ├── upload/          staff, device and app lists from CSV or Excel
    ├── cover.ts         stand-in and backup approvers
    ├── setup.ts         the Home page's totals and checklist
    ├── docs/            help articles: writing and search
    └── llm.ts           the only file that talks to the AI provider
prisma/                  database schema, migrations and the two fictional companies
docs/kb/, kb-globex/     the help articles the agent may quote
evals/                   test conversations and their checks
tests/                   unit tests
```
