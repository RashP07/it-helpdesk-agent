<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

# UI rules: Caret

This app's interface is built with Caret: React 19, Tailwind CSS v4 and Base UI, with Phosphor
icons and Motion. The components are source in `src/components`, imported from `@/components`.
In this Next.js app every Caret component and client helper starts with `"use client"`; keep that
when adding components. In server components, import icons from `@phosphor-icons/react/dist/ssr`.

- Docs index: https://caretui.rashmitaparmanik.com/llms.txt
- Every rule in full: https://caretui.rashmitaparmanik.com/llms-full.txt

## Compose, don't invent

- Build screens only from `@/components`. Before writing a class, find the component that fits:
  Button, IconButton, Select, Combobox, Field + Input, Textarea, SwitchChoice, CheckboxChoice,
  RadioGroup, Card, Table, KeyValue, Badge, Tabs, Dialog, Drawer, Menu, Popover, Tooltip, toast,
  Callout, Progress, Meter, Messages, Trace, Composer, Timeline, LogStream, CommandPalette.
- A screen's own classes do layout only: grid, flex, gap, padding, width, overflow, position.
  No new buttons, rows, tabs, pills or cards inside a screen.
- If nothing fits, add the component to `src/components` first, with every state and the
  keyboard path, then use it.

## Tokens, never raw values

- Color by role: `bg-page`, `bg-surface`, `bg-sunken`, `text-ink`, `text-ink-2`, `text-ink-3`,
  `border-line`, `border-line-strong`, `bg-accent`, and status tokens like `text-danger` or
  `bg-success-soft`. Never hex, rgb or Tailwind palette colors (`gray-500`, `blue-600`).
- Type: `text-display`, `text-h1`, `text-h2`, `text-title`, `text-subtitle`, `text-body`,
  `text-control`, `text-small`, `text-caption`, `text-code`. Weights: `font-normal`,
  `font-control`, `font-heading`.
- Radius by how far a thing floats: `rounded-inline` / `rounded-button` (4px), `rounded-control`
  (8px), `rounded-card` (12px), `rounded-dialog` (16px), `rounded-pill`.
- Motion: `duration-instant`, `duration-quick`, `duration-settle`; `ease-out` to enter and exit,
  `ease-in-out` to move, `ease-drawer` for sheets. Only transform and opacity on frequent motion.

## The look

- Hairlines first. Shadows only on things that float (menus, popovers, toasts, dialogs).
- The accent marks attention (the caret, live activity, the current item). Never a large fill.
- Controls are 36px tall. `size="sm"` only in dense chrome.
- Icons come from `@phosphor-icons/react`. Never draw your own SVG icons.

## Before you finish

- Every state is visible: hover, pressed, focus, selected, disabled, loading, invalid.
- Full keyboard path; icon-only controls use `<IconButton label>`.
- Check light and dark (`data-mode`), and at phone width.

# Project rules: IT Helpdesk Agent

- The LLM proposes; code decides. Every permission check lives in `src/lib/permissions.ts`,
  never in a prompt.
- Identity comes from the signed-in session, never from what the user types in chat.
- Who may come in is decided in `src/lib/auth/accounts.ts`: a typed email proves nothing; a code sent to it does (`src/lib/auth/codes.ts`).
  Google and Microsoft accounts are matched by issuer + subject, never by email. Never save, log or show a code outside development.
  `LoginCode` is the only table without a company; never put anything readable in it.
  Anything for demos or testing goes behind `demoSignInOn()`, which a built app can't turn on.
- Companies are kept apart in `src/lib/db.ts`. App code uses `dbFor(user.org.id)`, never `allCompaniesDb`
  (lint refuses it). A new table needs `orgId`, relations that include it, and a row in
  `prisma/seed-globex.ts`; `tests/isolation.test.ts` then tests it by itself.
- Every tool call goes through `src/lib/agent/run-tool.ts`: validate (Zod) → permission →
  limits → audit row → run or hold for approval → result in the audit row.
- A tool that creates or changes something sets `changes: true`; one that returns text typed by other
  people sets `othersText: true` and passes that text through `quote()`.
- Outside the agent, write the audit row in the same transaction as the change: `change()` in `src/lib/change.ts` does both.
- Audit rows are written only by `src/lib/audit.ts` (`writeAudit()`), and never changed or deleted: each one is numbered and sealed.
  Give it the rule that decided, and the request, ticket or person it's about. A new action needs a name in `ACTIONS` in `src/lib/audit-view.ts`.
  Never show a row's `input`: it can hold what someone typed in a private chat.
- Work the app does by itself is a job in `src/lib/jobs`. It must be safe to run twice and to run late: check what should be true now, and look at the row again inside the transaction.
- "Today" for a person's dates is `todayAt(db, officeId)` (`src/lib/days.ts`), the day at their office; for the company itself it's `todayFor(db)`.
- Working hours, weekends and holidays come from `loadHours()` (`src/lib/work-time.ts`), never from fixed days. A ticket reaches IT through `openTicket()` or `decideTicket()`, which start its time limit; a setting that changes working time must call `resetClocks()`.
- Someone with `active = false` and a `startsOn` hasn't started yet; they didn't leave.
- Chats are private. The only part anyone else may read is a question and answer its owner marked as bad, through `src/lib/feedback.ts`. Never show IT more of a chat than that, and never send feedback comments to the model.
- Analytics gives totals only: no names, and it never reads what a message says. A new call to the AI service saves its price with `saveAiUse()`.
  Reports take their period from `src/lib/period.ts`, so two pages never disagree.
- Emails go through `writeEmails()` (`src/lib/email.ts`), in the same transaction as their cause. No links, tokens or text typed by employees in the saved copy.
- Clean text people type or upload with `label()` or `lines()` (`src/lib/text.ts`) before saving it.
- Code that makes a request wait for someone, or moves one to someone else, calls `tellApprovers()` (`src/lib/tell-approver.ts`) in the same transaction.
- Checks in a guided fix come from the company's articles and are shown by code (`show` in a tool result). Never let the model write, change or skip one, and never mark a fix as worked unless the person said so (`src/lib/fixes.ts`).
- Companies can have thousands of people: page lists, use the searching pickers in `src/app/(app)/person-picker.tsx`, and read long
  lists with `everyRow` (`src/lib/db.ts`), because SQLite refuses very long ones.
- Only `src/lib/llm.ts` talks to the LLM provider (OpenRouter, model DeepSeek Flash, via the OpenAI-compatible API), so the provider can be swapped by changing `.env` (LLM_BASE_URL, LLM_MODEL).
- Secrets live only in `.env` (and Vercel's environment variables). Never commit, push, print or send them anywhere.
- Never read or display `.env`: exclude it from every search, and check settings only as "filled" or "empty". Before any commit, confirm `git status` does not list `.env` or `*.db`.
