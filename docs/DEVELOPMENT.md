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

- **How:** type a work email, get a 6-digit code, type the code. No passwords. `src/lib/auth/codes.ts` proves the inbox is theirs; `accounts.ts` decides what that email may do.
- **Codes** last 10 minutes, work once, stop after 5 tries, and only work in the browser that asked. Only keyed hashes are saved, for a day. At most 5 codes in 15 minutes and 30 a day for one email; a browser that signed in before has its own allowance, so a stranger can't lock someone out.
- **Getting in:** a company's list of people decides. The first time, a person says yes to the company themselves, because anyone can type any email in their list. Someone at two companies chooses. An invite link only tells people where to go; it lets nobody in without a code.
- **Staying in:** a working day, or 14 days if they tick the box. Admins always sign in every working day. The account and rights are checked on every request.
- **`LoginCode`** is the one table without a company, because it's used before we know which. `dbFor()` refuses it.
- **In development** no email is sent: the code is shown on the page. A built app never shows it, and without a mail service nobody can sign in there with a code.
- **Google and Microsoft** still work, hidden until their keys are filled in ([how](SIGN-IN.md)). Those accounts are matched by the provider's permanent id, and need an invite link.
- **Company admin:** a separate flag (`orgAdmin`), not a role. It opens Settings (apps and rules, departments, offices, admins). IT admins can't invite, change or offboard a company admin.
- **Ending it:** "Sign out everywhere", a changed email or offboarding deletes the person's account row, which ends their open sessions on the next click. After a changed email, the old address is told.
- **Demo people** exist only in `pnpm dev`. A built app refuses them, and refuses sessions made with them.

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
pnpm eval                 # 89 conversations against the real model (~4 min, ~$0.01)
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

**Dates:** a joiner can have a `"startDate"` and a leaver a `"lastDay"`, both like `"2027-01-05"`. Sending the joiner again with another date changes the plan.

Events: `employee.joined`, `employee.role_changed` / `employee.moved` (send only what changed: title, role, department, managerEmail, location, newReportEmails) and `employee.left`. Changes made this way show as "from HR" in the job history.

## First days, last days and time zones

A new joiner can have a **first day** in the future. Until then they can't sign in, have no apps and can't be chosen as a manager; IT already gets the laptop ticket. On the day they get their starter apps by themselves, and the admins hear that they can sign in now. A **last day** works the same way: the person works through that day and is offboarded after it. The admins get a week's notice. The person isn't told by the app.

In the database, someone who hasn't started has `active = false` and a `startsOn`. Someone who left has no `startsOn`. Which day it is depends on the time zone of the person's office, or the company's if the office has none (**Settings > Offices** and **Time zone**). At sign-up the company gets the time zone of the computer it signs up on, and can choose another one there.

## Work the app does by itself

`src/instrumentation.ts` calls the job runner once a minute while the server runs. No separate queue service is needed.

| Job | How often | What it does |
|---|---|---|
| `DATES` | 5 minutes | First and last days, and the week's notice |
| `REMINDERS` | 30 minutes | Requests undecided for 2 working days: one message per approver (or their stand-in), at most 3 times, then the IT admins hear about it |
| `TICKET_TIMES` | 5 minutes | Warns IT before a ticket's time limit, and says once when it has passed |
| `INVITES` | 1 hour | Reminds people who haven't used an emailed invite, twice, 3 days apart |
| `EMAIL` | 1 minute | Sends the emails that are waiting |

- Each company has its own row per job in the `Job` table. That row is also the lock, so two servers never do the same job twice, and one company's problem doesn't stop another's.
- A job asks "what should be true by now?", so whatever was missed while the server was off is caught up.
- Reminders only go out in the company's working hours, and waiting days don't count weekends or holidays.
- The jobs need a server that keeps running. On a host that sleeps between visits, something has to wake it up.
- `JOBS=off` stops them on one server.

**Emails.** There's no mail service yet. In development, emails are written and kept under **Settings > Emails**, marked "Test, not sent". A live app writes none until a service is connected: `mailSender()` in `src/lib/email.ts` is the one place to add it. An email that fails is tried 6 times over about an hour. One cut off in the middle is marked failed instead of being sent twice. Emails are deleted after 90 days. An invite's link is made at the moment of sending and never stored.

**Inviting many people** is under **People > Invite people**: everyone, or one department. A company can invite 1,000 people a day (`INVITES_PER_DAY`).

## Time limits on tickets

Set by a company admin under **Settings**: working days and hours, holidays, and the hours IT has for each priority (4, 8, 24 and 40 to start with; empty means no limit). Urgent tickets can count nights and weekends too, for a team that's on call.

- The clock starts when IT gets the ticket. Waiting for a manager doesn't count, and neither does time **on hold**, which needs a reason the requester can read.
- A warning goes out when three quarters of the time is gone: to whoever works on it, or to all IT admins if nobody does. When it's late, all IT admins hear it once. After a week on hold, the app asks once whether it still has to wait.
- IT can change the priority, because the agent only guesses it. A raised priority starts its shorter limit at that moment, unless the ticket was late already.
- A new joiner's laptop is due on their first day instead.
- Changing the hours, holidays or limits works out the open tickets again. Finished tickets keep the time they were promised.
- **Tickets > See what was late** counts what IT finished. Cancelled tickets and ones a manager denied are left out.

The sums are in `src/lib/work-time.ts`, the rules in `src/lib/ticket-clock.ts`. Not possible yet: different hours on different days, lunch breaks, night shifts past midnight, and holidays for one office only.

## Telling the approver

When a request starts waiting for someone, they get a message in the app and an email at once: the manager (or their stand-in), then the IT admins for the second approval of a high-risk app, and the new approver when a job change moves a request. `tellApprovers()` in `src/lib/tell-approver.ts` does all of them, in the same transaction as the request. One person gets at most 10 of these emails an hour. The `REMINDERS` job follows up later.

The menu shows how many decisions wait for you next to **Approvals**. It asks `/api/counts` again on each page, when you come back to the tab, and once a minute while it's in front (`src/lib/menu-counts.ts`).

## My profile

Everyone has a **My profile** page (`src/lib/my-profile.ts`): their own details, manager, team, devices with warranty, and apps with how they got each one. It takes no id, so nobody can open someone else's. A planned last day is never shown there.

**Something is wrong** opens a normal ticket for IT with what's recorded now next to what the person wrote. It changes no details itself, and there is one open ticket at a time for each kind (details, devices, apps).

## Guided fixes

"My VPN keeps dropping" starts the checks in the help article about it, one at a time. After each one the app asks if it helped.

- **Any article with a list works.** Each line that starts with `- ` is one check, and the lines under it belong to it. Numbered steps stay together as one check. Text above the list goes with the first check. The agent decides whether a list is about the person's problem, so "password rules" isn't treated as checks.
- **The AI doesn't write the checks.** Code copies them when the fix starts, keeps the place and shows them word for word. The model only says which answer the person gave.
- **The buttons use no AI**, so they're quick, free and don't count towards the hourly limit. Typing "nope, still broken" works too. Both go through the tool gate.
- **Nothing goes to IT without asking.** The ticket then lists what was tried, what couldn't be done and what wasn't tried.
- Someone can ask about something else halfway and go on later, for up to 7 days. Theft, security and broken hardware skip the checks.
- **On Analytics**, a problem counts as fixed only if the person said so and had no ticket opened in the 24 hours after.

The agent never changes anything on a laptop: a check is something the person does. The code is in `src/lib/fixes.ts`, the table is `Fix`.

## Feedback

- Under every saved answer in the chat there's a thumbs up and a thumbs down. A bad vote asks what was wrong and says who will see it **before** anything is sent.
- **Chats stay private.** IT sees the one question and answer, and the articles the agent read. A good vote is only counted.
- Someone can rate their ticket on **My requests** for 30 days after IT closed it. Not if the manager refused it, if it was cancelled, or if they worked on it themselves.
- IT admins work through the bad ones under **Feedback**: improve or write an article and mark it as fixed, open the ticket again with a new time limit, or mark it as read. They can write a reply.
- Changing a vote puts it back on IT's list. Taking it back removes it.
- Votes aren't in the audit log; what IT does with them is. Comments never reach the AI model.

The rules are in `src/lib/feedback.ts`.

## Audit log

- **Everything is there**, not only the newest: search by person, app or ticket number, filter by kind, result and days, and download what you see as a CSV file. The download is recorded too.
- **The story of one request.** Open a row to see every step in order, with the company rule that decided it and, for the agent, the AI model and the version of its instructions. The Apps list on a person's page links to it, to answer "why do they have this?".
- A step that has no record is taken from the request itself, and the page says so.
- **Changed records are noticed.** Each row has a number and a seal made with a key from `AUTH_SECRET`. Once a day, and with **Check now**, the app looks for changed rows, missing numbers and a changed counter, and tells the admins.
- What that can't show: rows from before it existed, rows from before `AUTH_SECRET` was last changed, and changes by someone who has the server's secret as well as the database. It also can't stop anyone from changing the database. It only shows it.
- **Chats stay private.** The log says that something came from a chat, never what was said. What someone typed is kept in `input`, which is not shown or downloaded.

Writing and checking is in `src/lib/audit.ts`, reading in `src/lib/audit-view.ts`. A new action needs a plain name in `ACTIONS` there; a test reminds you.

## Analytics

IT admins and company admins get one page of totals for the last 7, 30, 90 or 365 days.

- **Worked out from the real rows each time**, so it matches the Tickets pages. All reports take their period from `src/lib/period.ts`: whole days on the company's calendar.
- **Finished by the agent alone** is the share of chats where the agent did something, nobody marked the answer as bad, nobody had to approve, and the person had no ticket opened in the chat or in the 24 hours after. Chats where it used no tool ("thanks") are left out. It can't prove that a problem is gone.
- **Usual time to finish** is the middle value in working time, without holds. It starts when the time limit starts, so raising a ticket's priority or opening it again starts it again.
- **The cost of the AI** is saved for each call in the `AiUse` table (`src/lib/ai-use.ts`): the model, the amount of text and the price, never the question or the person. A failed save never stops an answer. Calls that time out have no price.
- **Chats stay private.** The page reads when messages were sent and the saved result of each tool, never the words, and shows no names.

The sums are in `src/lib/analytics.ts`, with every definition at the top.

## Demo video and screenshots

```bash
pnpm build && pnpm demo:record            # docs/demo.mp4 and docs/images/*.png
pnpm demo:record --stills                 # screenshots only
```

Drives the real app in a hidden Edge or Chrome window, on its own database (`demo.db`), with real AI calls. Waits for the AI are shortened in the video.

## Project structure

```
src/
├── app/(app)/           pages: home, chat, requests, approvals, tickets, people, devices, articles, analytics, audit, settings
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
    ├── ticket-clock.ts  time limits on tickets
    ├── fixes.ts         going through an article's checks, and the handover to IT
    ├── feedback.ts      ratings of answers and tickets
    ├── audit.ts         writing audit rows, and noticing changed ones
    ├── audit-view.ts    search, the story of a request, the download
    ├── analytics.ts     the totals on the Analytics page
    ├── ai-use.ts        saves what each AI call cost
    ├── period.ts        "last 30 days", the same on every report
    ├── work-time.ts     working hours and holidays
    ├── jobs/            work the app does by itself: dates, reminders, time limits, invites, audit check, emails
    ├── email.ts         writing and sending emails
    ├── days.ts          calendar days and time zones
    ├── upload/          staff, device and app lists from CSV or Excel
    ├── cover.ts         stand-in and backup approvers
    ├── tell-approver.ts tells whoever decides, the moment a request starts waiting for them
    ├── setup.ts         the Home page's totals and checklist
    ├── docs/            help articles: writing and search
    └── llm.ts           the only file that talks to the AI provider
prisma/                  database schema, migrations and the two fictional companies
docs/kb/, kb-globex/     the help articles the agent may quote
evals/                   test conversations and their checks
tests/                   unit tests
```
