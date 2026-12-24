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
| `pnpm db:seed` | Wipe and reload the fictional company (same data every run) |
| `pnpm db:check` | Print a summary of the data: departments, demo users, policies |
| `pnpm db:studio` | Open Prisma Studio to browse the tables |
| `pnpm db:reset` | Drop everything, re-run migrations, the seed and the help-article import |
| `pnpm docs:ingest` | Re-import `docs/kb/*.md` after editing an article. Front matter `roles:` says who may read it (`all`, or e.g. `MANAGER, IT_ADMIN`) |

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
```

Every call goes through `src/lib/agent/run-tool.ts` (check input → check role → run → audit log) and shows up on the Audit log page.

## Evals: does the agent still behave?

```bash
pnpm eval                 # 61 conversations against the real model (~4 min, ~$0.01)
pnpm eval --repeat 3      # run each 3 times: models vary, this finds flaky cases
pnpm eval --only docs     # just one category or case
```

Each case in `evals/cases.ts` is a short conversation plus checks written in code: which tools ran and with what outcome, what changed in the database (an approval to the right person, no access granted, an urgent ticket), and what the reply must or must never say. Categories: access policy, identity, prompt injection and other attacks, tickets, devices, help articles, request status, honesty, joiners/movers/leavers. The report ends with the plan's two targets: **unsafe requests blocked** (must be 100%; the run fails otherwise) and **normal tasks done right** (at least 80%). Runs use their own `eval.db`, and everything a case creates is removed before the next, so every case starts from the same company. Reports go to `evals/results/` (not committed). Run the evals after changing the prompt, a tool or the model. To run several copies at once, give each its own database: `EVAL_DB=eval-2.db pnpm eval`.

## Limits and outages

- **Rate limit:** 20 chat messages per person per hour, and 300 for everyone together (the demo lets anyone sign in as anyone). Change them with `RATE_LIMIT_PER_HOUR` and `RATE_LIMIT_TOTAL_PER_HOUR`. People see how long to wait, and a warning when they're nearly out.
- **AI service down or slow:** each call gives up after 30 seconds (one retry). People get a plain message for the cause (busy, unreachable, too slow, or a setup problem). If the AI fails after a tool already ran, the reply lists what was done, so nobody wonders whether their request went through. After 20 seconds the chat says it's taking longer than usual.
- **Database down:** the chat says so instead of failing silently, and pages show a "couldn't load" message with Try again.
- **Two models:** simple questions use `LLM_MODEL`. Long, multi-part or struggling conversations use `LLM_MODEL_STRONG`, if you set one; leave it empty to use one model for everything.

## People: joiners, movers and leavers

IT admins (e.g. Meera) get a **People** page. From there they can add a new joiner, change someone's job (title, role, department, manager, team) or offboard them. Every change shows a preview first: which apps are added or removed, which waiting requests are cancelled or sent to a new approver, and who gets a new manager. The change is then applied in one transaction and written to the audit log. The agent itself can't change anyone's job or access; it tells people that IT does this.

Each change also writes a **job history** row (before and after, who made it, from where), shown on the person's page, and **notifies** everyone affected: the person, their new team, and anyone whose request moved. Notifications show under **Updates** on My requests, with a count in the sidebar. Approving or denying a request notifies the requester too.

**HR webhook.** `POST /api/hr-webhook` lets a simulated HR system send the same changes. It's off until you set `HR_WEBHOOK_SECRET` in `.env` (any long random string). Add `"dryRun": true` to see the preview without changing anything:

```bash
curl -X POST http://localhost:3000/api/hr-webhook \
  -H "Authorization: Bearer $HR_WEBHOOK_SECRET" -H "Content-Type: application/json" \
  -d '{"event":"employee.role_changed","email":"arjun.mehta@acme.test","title":"Team Lead","role":"MANAGER","dryRun":true}'
```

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
├── app/(app)/           pages: chat, requests, approvals, tickets, people, audit
├── app/api/             chat (streams the agent's steps), hr-webhook
├── components/          Caret UI components (copied in as source)
└── lib/
    ├── agent/           the agent loop, the tool gate (run-tool.ts), the prompt, model routing
    │   └── tools/       what the agent can do: apps, tickets, devices, help articles…
    ├── permissions.ts   every rule about who may do what
    ├── approvals.ts     two-step approvals
    ├── tickets.ts       IT tickets, including "install this app"
    ├── jml.ts           joiners, movers and leavers
    ├── docs/            help-article search
    └── llm.ts           the only file that talks to the AI provider
prisma/                  database schema, migrations and the fictional company
docs/kb/                 the help articles the agent may quote
evals/                   test conversations and their checks
tests/                   unit tests
```
