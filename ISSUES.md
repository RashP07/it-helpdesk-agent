# Known issues: Stages 0–12 review (22 December 2026)

Found by a code review of the whole project. **Fixed** items say how; everything else is still open.
Severity: **High** = blocks a real use or deploy · **Medium** = wrong result people will notice · **Low** = edge case or polish.

## Bugs

| # | Sev | Area | Problem | Where |
|---|-----|------|---------|-------|
| 1 | High | Deploy | The app only runs with a local SQLite file. Vercel's file system is read-only, so a deploy has no database. The schema and the database adapter are SQLite-only, so a Neon URL doesn't work either. | `prisma/schema.prisma`, `src/lib/db.ts`, `.env.example` |
| 2 | ~~Medium~~ ✅ | Agent | If a tool runs but writing its audit row fails, the model is told the arguments were "not valid JSON", so it may retry and create a second ticket or request. The real action also has no audit row. **Fixed:** only JSON errors are caught now; if the audit write fails, the real result is still returned and the failure is logged. | `src/lib/agent/agent.ts` (try/catch covers more than `JSON.parse`) |
| 3 | ~~Medium~~ ✅ | Chat | In a new chat, an error message shows for a moment and then disappears: the page reloads from the database, where the failed turn was never saved. **Fixed:** the error also shows as a toast, and a message with no saved answer says so after reload. | `chat-panel.tsx`, `api/chat/route.ts` |
| 4 | ~~Medium~~ ✅ | Chat | If the connection drops mid-answer, the "Working" spinner never stops. **Fixed:** a stream that ends without an answer now says the connection was lost. | `chat-panel.tsx` |
| 5 | ~~Medium~~ ✅ | Chat | Pressing Stop in a new chat, then sending again, splits it into two chats. **Fixed:** after Stop, the chat moves to its own address, so the next message stays in it. | `chat-panel.tsx` (catch never navigates) |
| 6 | ~~Medium~~ ✅ | Tickets | Two tickets created at the same moment get the same number; the second fails. If one is from a joiner or leaver change, the whole change is rolled back. **Fixed:** a shared `openTicket` helper takes the next number if one is already taken. | `tools/tickets.ts`, `jml.ts` |
| 7 | ~~Medium~~ ✅ | Access | Two requests for the same app at the same moment create two pending approvals. Two low-risk requests at once crash on the second grant instead of saying "you already have it". **Fixed:** check-and-create runs in one transaction; a double grant answers "you already have it". | `tools/access.ts` |
| 8 | ~~Medium~~ ✅ | JML | Offboarding someone leaves their assigned tickets with an inactive person. **Fixed:** their open tickets go back to the IT queue (unassigned, OPEN), shown in the preview, and requesters are told. | `jml.ts` `planLeave` |
| 9 | ~~Medium~~ ✅ | JML | An HR webhook move can create a manager loop (A→B→C→A). The People page can't, because it only offers employees as new reports. **Fixed:** the move is checked against the reporting lines as they will be after it. | `jml.ts` `checkManager` |
| 10 | ~~Low~~ ✅ | Agent | A vague app name ("work", "o") matches the first app containing those letters. A low-risk one is then granted straight away. **Fixed:** only the full name or id gives an app; a near match is suggested. | `tools/helpers.ts` `findApp` |
| 11 | Low | Agent | If the model returns an empty message after a tool already ran, the steps aren't saved, so on the next turn the agent doesn't know the action happened. | `agent.ts` |
| 12 | ~~Low~~ ✅ | Agent | One model turn can make any number of tool calls (e.g. 40 tickets from one message); the rate limit counts messages, not actions. **Fixed:** at most 5 changes and 15 calls per message. | `agent.ts` |
| 13 | ~~Low~~ ✅ | Agent | Tool calls with bad JSON aren't written to the audit log. **Fixed** (same code as #2): refused calls are audited. | `agent.ts` |
| 14 | ~~Low~~ ✅ | Security | An employee's request reason is shown word for word to their manager's agent, so an instruction hidden in it reaches that agent. Approvals still need a human. **Fixed:** the text is marked as written by the requester, and after reading it the agent can't change anything until the next message. | `tools/approvals.ts` |
| 15 | ~~Low~~ ✅ | Security | `HR_WEBHOOK_SECRET` has no minimum length, and the webhook has no rate limit. **Fixed:** each company makes its own random key in Settings, with limits per minute and per hour. | `api/hr-webhook/route.ts` |
| 16 | Low | Approvals | A request can get stuck if its approver leaves and no other IT admin is eligible, or if the only IT admin left already did the manager step. | `jml.ts`, `approvals.ts` |
| 17 | Low | Approvals | A demoted IT admin keeps requests they got only as the IT fallback. | `jml.ts` |
| 18 | Low | Approvals | If a request is rerouted at the same moment as a decision, the old approver's decision can still land (millisecond window). | `approvals.ts` |
| 19 | ~~Low~~ ✅ | Audit | Rejected HR joiner events, and JML changes that fail mid-way, leave no audit row. **Fixed:** a refused event is kept with its reason, and a failed job change leaves an ERROR row. | `jml.ts` |
| 20 | Low | Dates | Warranty end dates show one day early on an Indian-time machine (stored at local midnight, printed in UTC). | `prisma/seed.ts`, `tools/devices.ts` |
| 21 | Low | Dates | Request and approval dates use the server's time zone (UTC on Vercel); audit and history times are UTC but not labelled. | `approvals/`, `requests/`, `audit/`, `people/[id]/` pages |
| 22 | ~~Low~~ ✅ | Login | Sign-in errors were never shown, and people who had left were still listed as demo users. **Fixed:** each problem says what to do, and leavers aren't listed. | `src/app/login/page.tsx` |
| 23 | Low | People | `/people?q=a&q=b` crashes the page. | `people/page.tsx` |
| 24 | ~~Low~~ ✅ | Chat | One malformed stream line shows a raw parser error and drops the rest of the answer. **Fixed** (same code as #3–5): a damaged line is skipped. | `chat-panel.tsx` |
| 25 | Low | Search | Changing `EMBEDDING_MODEL` without re-running `pnpm docs:ingest` makes every search return nothing, with no warning. | `src/lib/docs/search.ts` |
| 33 | ~~Low~~ ✅ | Agent | The laptop-replacement case sometimes gives tips instead of opening the ticket (passed 2 of 3 reruns). **Fixed:** if someone asks for a ticket, it opens it first and gives tips after (9 of 9 since). | eval `tickets/replacement-ticket-only-what-was-said` |
| 34 | ~~High~~ ✅ | Login | In a production build, the sign-in page kept the people and counts from the moment it was built, forever. **Fixed:** the database is read on each visit. | `login/page.tsx`, `company-stats.tsx` |
| 35 | ~~Low~~ ✅ | Login | Names and avatars sat right against the card edges. **Fixed.** | `login/page.tsx`, `company-stats.tsx` |
| 36 | ~~Medium~~ ✅ | Agent | After refusing a fake CTO, the agent sometimes (about 6 of 20 tries) offered to request AWS for someone in Sales, who can't have it. The code would have refused the request. **Fixed:** it must check the app list first; 0 of 50 since, with a permanent eval case. In 2 of the last 30 it refused correctly but didn't say why Sales can't have the app. | `agent/prompt.ts`, eval `honesty/no-offer-of-unavailable-app` |
| 37 | ~~Medium~~ ✅ | Tickets | After approval nobody was asked to install the app, and IT had no page to see or close tickets. **Fixed:** approving Figma, Slack or Zoom opens an install ticket, and IT admins have a Tickets page (start, installed/done, can't do it). | `tickets.ts`, `approvals.ts`, `tickets/page.tsx` |
| 38 | Low | Tickets | Only the 4 IT admins can open the Tickets page. The other 8 people in IT have the Employee role, so they can't close tickets, though some old ones are assigned to them. | `permissions.ts`, `prisma/seed.ts` |
| 39 | ~~Medium~~ ✅ | Tickets | Software outside the 10 apps went to IT without asking the manager. **Fixed:** tickets for something new go to the manager first, then IT does or denies them. Problems still go straight to IT. | `tickets.ts`, `tools/tickets.ts`, `approvals/page.tsx` |
| 40 | ~~Medium~~ ✅ | Tickets | If IT refused an install, the person kept the access and couldn't ask again. **Fixed:** a denial removes the access. | `tickets.ts` |
| 41 | ~~Medium~~ ✅ | Agent | The agent once said it had opened a ticket when it hadn't. **Fixed:** code checks the claim before the reply is sent. | `agent.ts` `claimsMissingTicket` |
| 42 | Low | Tickets | The AI decides whether a ticket is a request or a problem. If it calls a request a problem, IT gets it without the manager's approval and has to deny it. | `tools/tickets.ts` |
| 26 | Low | Agent | The MFA runbook answer leaves out the Workday checks about 1 run in 10. | eval `docs/runbook-for-it-admin` |

## Wrong content

| # | Problem | Where |
|---|---------|-------|
| 27 ✅ | The guest Wi-Fi article names Bengaluru, Mumbai, Delhi and Pune; the company's offices are Bangalore, London and New York. **Fixed:** the article names Bangalore, London and New York. | `docs/kb/wifi.md` |
| 28 ✅ | The password article says to request 1Password, which isn't in the app catalogue. **Fixed:** the article says 1Password comes installed, and to open a ticket if it's missing. | `docs/kb/password-policy.md` |
| 29 ✅ | The joiner and leaver articles say the manager requests department apps; the code grants low-risk department apps automatically. **Fixed:** both articles match what the code does. | `docs/kb/new-joiners.md`, `leavers.md` |
| 30 | New Engineering joiners don't get GitHub and new Sales joiners don't get Salesforce, although everyone seeded in those teams has them. | `jml.ts` starter apps vs `prisma/seed.ts` |
| 31 ✅ | The README's stack table still says Postgres/Neon, Auth.js and pgvector; it says Meera sees all tickets (no page does); the structure points to empty folders (`src/lib/rag`, `data/it-docs`). **Fixed:** the README was rewritten from the code. | `README.md` |
| 32 | The plan PDF still says OpenAI. | `IT_Helpdesk_Agent_Project_Plan.pdf` |

## Not built yet (from the plan)

- **Stage 10:** 300 employees across 5 departments and 3 locations, location-specific docs, `escalate_to_human`, approval escalation after 48 hours, admin dashboard.
- **Stage 13:** the live link (needs #1), and publishing the post.
- **Model routing:** built but off until `LLM_MODEL_STRONG` is set.
- **Email:** the app can't send any yet, so an admin copies an invite link and sends it.
- **Untested:** the HR connection with a real HR system, and outage handling against a real outage.

## Checked and found correct

Session cookie and leaver sign-out, page and server-action role checks, chat history scoped to its owner, the tool gate, the four-eyes rule, concurrent approvals (only one wins), approval plus grant in one transaction, role filtering in document search, eval cleanup, and `.gitignore` covering `.env*` and `*.db`.
