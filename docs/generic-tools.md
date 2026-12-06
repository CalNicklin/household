# Generic tools: done when every line is true

The agent's tools are generic capabilities, not features. The model reads people's words into typed
fields. Code checks the fields, fills in what wasn't said and says so, enforces permissions, places
and words things. A new kind of thing is a new registered handler. It never needs a new tool, or an
edit to a tool or the registry.

This checklist was reviewed by Fable (2026-12-06) and revised. Each line names how it is proven, and
`pnpm check` runs every test named here.

## Pinning today's behaviour first

- [x] GT-1 Retired by the owner: tests no longer pin what a model reads or says. A golden file was captured on `main` and kept the replies identical through the tool change (exceptions listed in the PR). After that, the golden test, `routing.json` and `scripts/route-check.ts` were deleted. What the model does with people's words is proven by real-model evals (GT-27) only.

## Building blocks (contracts first)

- [ ] GT-2 `contracts` defines `zWhen`, one typed time for every tool:
  - `on`: today, tomorrow, a weekday or an ISO date. It is the first day; when it's left out, it's today.
  - `at`: the hour and minute as said, with am or pm only if said.
  - `part`: a `PartOfDay`.
  - `inMinutes`.
  - `window`: from and to, as HH:MM.
  - `until`: the last day, as an ISO date, weekday or tomorrow.
  - `days`: the weekdays it may fall on.
  - `cron`: a standard five-field cron (minute, hour, day of month, month, day of week) for something that repeats at a fixed time.

  Cron has its standard meaning only. `*` in the minute or hour field is refused, with "give a time, or leave cron out". Seconds, a sixth field, `@` macros and `L`/`W`/`#` are refused with what to send instead. A one-off is never cron. Proven by a table test of valid and invalid `when`s.
- [ ] GT-3 One time resolver, `server/rules/when.ts`, turns a `zWhen`, the time now and the house's time zone into a day, a time or a window, and the days it covers. Its rules:
  - It resolves a bare hour, a part of the day and "already gone" exactly as `whenFromWords` does today: "at 8" is the next 8 o'clock still to come; "tonight" is 20:00; today's weekday is next week's once its time has gone.
  - It reports anything it assumed.
  - A `when` that is already over, or has no occurrence at all, is an `error` saying what to send.
  - Cron occurrences come from a cron library (MIT), in the house's time zone. On a clock-change day, a time that doesn't exist moves to the next one that does, and a time that happens twice counts once.

  Every existing case in `remind.test.ts` and `when.test.ts` passes through it, plus cron, window and clock-change cases.
- [ ] GT-4 One "In view" list is built for every app and Telegram prompt. Every registered handler adds what a person can name right now: the adults, the contacts, reminders, day statuses, bookings, deliveries, routines waiting, lists, and the card the message is about, marked "(About)".
  - It is numbered, in sections, and holds no more than `Limits.inView` items, which has its reason.
  - The prompt and the tools number it the same way, because the ids shown are kept on the job.
  - It replaces the "Reminders coming up", "Routines waiting to save" and "About ref" lines.
  - Each item is one line, with look-alike characters normalized, so nobody's words can pass for a mark or a new line.
  - Email gets no In view (PRV-3).

  Proven by unit tests and a prompt snapshot.
- [ ] GT-5 One people resolver. `who` is "me", "us", or In-view numbers of adults or contacts. It returns `{ kind: adult | contact, id }`, and each handler declares which kinds it takes. A number that isn't an adult or contact, or a kind the handler doesn't take, is an `error`. Proven by unit tests.

## Tools

- [ ] GT-6 The agent has exactly seven tools: `add`, `schedule`, `change`, `remove`, `act`, `look` and `confirm`. No tool is named after a feature. MCP's own tools (CH-9) are a separate surface and are untouched. Proven by a test asserting the list.
- [ ] GT-7 The tool inputs are:
  - **`add`:** `{ kind, to?: ref, items: [{ text, tags?, attrs? }] }`. `kind` is backlog, shop, list item or contact.
  - **`schedule`:** `{ kind, what?, when, who?, count?: { times, per: week }, minutes?, attrs? }`.
  - **`change`:** `{ changes: [{ ref, what?, when?, who?, count?, minutes?, attrs? }] }`. Handing a card to another adult is `change { ref, who }` (MOM-6).
  - **`remove`:** `{ refs }`.
  - **`act`:** `{ ref, action }`, where action is done, not today, snooze or accept.
  - **`look`:** `{ view, when? }`.
  - **`confirm`:** `{ refs, answer: save | drop }`.

  `kind` and `view` are enums built at start-up from the registered handlers. `attrs` is checked against the handler's own `contracts` schema:
  - day status: `status`;
  - routine: `conditions`;
  - delivery: `shop`, `needsSomeoneIn`;
  - contact: `role`, `freeDays`.

  Every field and enum comes from `contracts`, with `.describe()`.
- [ ] GT-8 No tool input carries a phrase for code to parse.
  - The only free-text fields are content: `what`, `text`, an item's text and the delivery's `shop` name.
  - `ref`, `to` and `who` are In-view numbers or "me"/"us". A raw id or a name is refused.
  - A test walks every tool's input schema, and every registered `attrs` schema, and fails on any other string field that isn't an enum, an ISO date, HH:MM or a cron.
- [ ] GT-9 No code in the house reads meaning from someone's words. The model reads them into typed fields; code only checks, stores and acts on those. The phrase readers that the practice model still needs move to `server/agent/practice-*`, and the rest are deleted:
  - `dayIn`/`daysIn`, `clockWords`, and the tag and deadline readers, to `practice-words.ts`;
  - `parseOrder`, to `practice-orders.ts`;
  - the old reminder and routine phrase readers;
  - list-name fuzzy matching.

  A Fallow boundary rule fails any import of `server/agent/practice-*` from outside the practice model and its tests.
  - Tags (CAP-3): a backlog item's tags are its `attrs.tags` on `add`, at least one, always sent by the model. Code never guesses them: an item without them is refused, with what to send. The unused `tag_hints` table goes.
  - Deadlines (CAP-2, HOU-178): when an item's words say when it's needed by, the model sends `attrs.neededBy` (its last day, and a time on it if said). Code turns that into one instant, stores it on the item as `neededBy` and says it back. The planner, the Backlog screen and Pencil it in read only that instant, never the item's text.
  - `looksLikeOrder` stays in the email adapter. It is the PRV-3 gate that decides whether an email may be read at all, before any model sees it, so it can't be the model's job.
- [ ] GT-10 Tools are thin. A tool file:
  - validates its input;
  - resolves the building blocks;
  - asks the policy;
  - looks up the handler by `kind`, or by the ref's kind;
  - runs it, applies nothing itself and returns.

  Tool files import no domain router and no handler. Their descriptions and examples are assembled from fragments each handler registers. Enforced by a Fallow boundary rule, and by a test that tool source files name no kind.
- [ ] GT-11 Every tool returns `{ done: [{ ref, kind, what }], asked?, error?, say, data? }`, where `data` is typed per handler: a routine's read-back with what was assumed (RTN-1), and the what-now pick (MOM-2). Validation and policy refusals come back as `error` with what to send instead. Infrastructure failures still throw, so DBOS retries them. Proven by tool tests.

## Registry, capabilities, effects, policy

- [ ] GT-12 The capability interfaces are `Addable`, `Schedulable`, `Changeable`, `Removable`, `Actionable`, `Viewable` and `Confirmable`. A handler registers `{ kind, capabilities, attrs schema, accepts who-kinds, describe, examples, inView }` and implements only those capabilities. The registry holds no rules: it looks up by kind. A test registers a fake handler and uses it through the real tools, the policy and In view, with no change to any tool or registry file (Open/Closed).
- [ ] GT-13 The handlers are: reminder (one-off and cron-recurring), day status, routine, booking, delivery, backlog, shop, list item, contact, card (a thing on the screen: hand-over, act), plus the views one thing and day. Each handler writes through one domain router, as the acting person (CODE-4, CODE-5). Reads, placing and replanning go through the resolvers, the planner and effects.
- [ ] GT-14 Reminders can repeat. A reminder with `when.cron` is stored with its cron and shows and messages on each occurrence, under the same CAP-10 rules as a one-off. Cancelling it cancels every occurrence to come. Proven by rule tests, a job test and an e2e test ("remind me every Monday at 7 to put the bins out").
- [ ] GT-15 Handlers return side effects as typed, serialisable `Effect[]`: replan days, notify a person, close a ref, ask a sitter, remember, long (AUT-1 shop runs) and sessions to calendar (RTN-4). One runner applies them. No tool or handler writes `scope.effects`. Proven by a grep test and the existing effects tests.
- [ ] GT-16 One permission policy, `can({ actor, channel, viaTap, withPhoto, capability, kind, authoredBy })`, is the only place the agent decides PRV-1, PRV-3 and HOU-177.
  - The table is generated first from `main`'s behaviour, and no cell changes.
  - Email may do only what it may do today.
  - Done or not today on a reminder is a tap only.
  - A photo's words never `confirm`.
  - The domain routers' own checks stay as a second line.

  A table test covers every cell.
- [ ] GT-17 A handler may require a read-back before saving (routines do). `schedule` and `change` then leave its things waiting, and `confirm` saves or drops them. Nothing is saved before yes (RTN-1). Proven by tool tests.
- [ ] GT-18 Each handler words its own outcomes into `say`. One composer joins them, putting a closing question last. The model words the reply, and `clampReply` still enforces MOM-9. Proven by unit tests.
- [ ] GT-19 Each `toolCalls` record carries the handler `kind`. The job `intent`, the conversation view (MOM-2) and `server/rules/history.ts` read the kind, not an old tool name. Proven by their tests.

## Contacts

- [ ] GT-20 The household domain has a generic `contacts` table, `{ id, name, role, metadata }`, and `contact_identities` (channel, address).
  - `role` is an `as const` `ContactRole` in `contracts`: sitter and other.
  - `metadata` is typed per role in `contracts`: a sitter has `freeDays`.
  - A drizzle-kit migration copies `sitters` and `sitter_identities` into them and points `sitter_bookings` at contacts (renamed `bookings`), with relations declared (CODE-6).
  - The old tables are dropped.
- [ ] GT-21 Everything that read sitters reads contacts with the sitter role: the PRO-1 warning, the sitter ask, LRN-4 free days, views, the PRV-7 export and delete, and the practice seed. `allowedRecipients` (PRV-8) returns identities of sitter-role contacts only, which is tested. Their existing tests and the e2e pass.
- [ ] GT-22 A contact can be added or changed by message ("Hannah's a babysitter, she's free Tuesdays") through `add` and `change` with kind contact. Never from email or a photo's words. A tool never adds or changes an identity: identities come only from the seed or Settings. A contact named like an adult is refused, so `who` is never ambiguous. Proven by tool and policy tests.
- [ ] GT-23 A sitter is messaged only by a person's tap on the PRO-1 card, as today. Proven by the existing sitter tests.

## Behaviour kept

- [ ] GT-24 Every remaining test of plain code passes: rules, routers, policy, handlers called with typed input, taps, timers and views. No test sends words to a model, practice or stubbed, and asserts on what it chose or said: those cases are deleted, and evals cover them (GT-27).
- [ ] GT-25 Every remaining Playwright e2e test passes. A journey that typed words only to set something up gets its setup from a model-free path: `script` (in `e2e/fixtures.ts`) fixes the exact typed tool calls the practice model makes for those words. A journey that tested what the model did with the words is deleted.
- [ ] GT-26 The practice model, still used for `pnpm dev` and the preview without a key, sends only the seven generic tools, with In-view numbers. It has no tests of its own.
- [ ] GT-27 `pnpm eval` gets a baseline on `main` and is run again after, with cases for every handler and the risky readings:
  - "at 8", "730", "tonight", "in an hour", and today's weekday after its time;
  - a weekly cron reminder;
  - "3 times a week, not Tuesdays";
  - a delivery with a window;
  - "not away Saturday after all";
  - "Hannah's doing Thursday";
  - an unknown name, and an ambiguous ref;
  - a hand-over;
  - an order email;
  - "what should I do".

  Evals run on a real model, by hand in dev before a PR is opened (`pnpm eval`). They are not a CI gate, because of the API cost. The score is at least `main`'s baseline, and the PR gives the run's result. If the key is refused, the PR says so, and the merge waits.

## Clean-up and docs

- [ ] GT-28 The 17 old agent tools and their helpers are deleted, and Fallow reports no unused exports, files or dependencies. MCP tool names are untouched.
- [ ] GT-29 `AGENTS.md` (still under 60 lines, CODE-9) says that tools are generic, that a new feature is a registered handler (never a tool), and how `when` and cron are used.
- [ ] GT-30 `README.md`'s architecture section shows the layers: tools, then policy and registry, then handlers, then domain routers, with resolvers, In view and the effects runner.

## Proof

- [ ] GT-31 `pnpm check` passes in CI on the PR's last commit.
- [ ] GT-32 `agent-review` is green. While it can't run (refused key), a fresh reviewer reviews the diff for correctness and security instead, per `AGENTS.md`. Findings are fixed or answered, and listed in the Review section.
- [ ] GT-33 The journeys are performed on the PR's preview with screenshots:
  - a reminder set, moved and cancelled;
  - a weekly reminder;
  - a slow day;
  - an away weekend set ahead;
  - "Hannah's doing Thursday" clearing the warning;
  - a contact added;
  - a list add;
  - a routine read back and saved;
  - "Tom can do it";
  - "what should I do".

## Not in this work

- CAP-2 says items have "no due-date field". Backlog items now keep `neededBy` (GT-9), at the owner's request, so deadlines are read once by the model rather than re-parsed from the text by code. It is never shown, never overdue and never a priority, and it only keeps suggestions before it, so CAP-2's behaviour is unchanged. The wording of the CAP-2 line is for its owner to settle on its issue.
