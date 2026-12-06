# Generic tools: done when every line is true

The agent's tools are generic capabilities, not features. The model reads people's words into typed
fields. Code checks the fields, chooses which domain handles them, enforces permissions, places and
words things. Each line below names how it is proven. `pnpm check` runs every test named here.

## Building blocks (contracts first)

- [ ] GT-1 `contracts` defines `zCron`: standard five-field cron (minute, hour, day of month, month, day of week), with `*`, numbers, ranges, lists, steps, and three-letter month and day names. Seconds, a sixth field, `@` macros and `L`/`W`/`#` are refused with a message saying what to write instead. Proven by a table test of valid and invalid expressions.
- [ ] GT-2 One schedule resolver in `server/rules/schedule.ts` turns `{ cron, from?, until? }`, the time now and the house's time zone into occurrences. Its rules:
  - **Bounds:** `from` and `until` are local dates that bound the cron. A one-off is a cron bounded to one day.
  - **No fixed time:** a `*` minute and hour means "that day, no fixed time".
  - **Windows:** an hour range (`* 8-12 * * *`) is a window.
  - **Clocks change:** a time that doesn't exist on a clock-change day moves to the next one that does, and a time that happens twice counts once.

  Proven by unit tests: one-off, weekly, spans, windows, no time, clock changes in Europe/London, and a time already gone.
- [ ] GT-3 One people resolver turns `who` into person or contact ids. `who` is: "me", "us", an adult's name or a contact's name. A name it doesn't know is never guessed: it comes back as `unknown`, and the tool asks. Every tool that names people uses it. Proven by unit tests.
- [ ] GT-4 One "In view" list is built for every app and Telegram prompt. Every handler adds the things a person can name right now: reminders, day statuses, bookings and deliveries, routines waiting, lists, contacts, and the card the message is about, marked "(About)".
  - It is numbered and shows no more than a named limit in `contracts/limits.ts`.
  - The prompt and the tools number it the same way, because the ids shown are kept on the job.
  - It replaces the "Reminders coming up", "Routines waiting to save" and "About ref" lines.
  - The words it shows are one line each, and nobody's words can pass for its marks.

  Proven by unit tests and a prompt snapshot.

## Tools

- [ ] GT-5 The agent has exactly these tools: `add`, `schedule`, `change`, `remove`, `act`, `contact`, `look`, `confirm`. No tool is named after a feature. Proven by a test asserting the list.
- [ ] GT-6 The tool inputs are:
  - **`add`:** `{ to: ref, items: [{ text, tags?, neededBy? }] }`. `to` is a collection in In view: the backlog, the shop, a list, or contacts.
  - **`schedule`:** `{ what, cron, from?, until?, who?, notify?, contact?, status?, timesPerWeek?, minutes? }`.
  - **`change`:** `{ changes: [{ ref, ...any schedule or add field }] }`.
  - **`remove`:** `{ refs }`.
  - **`act`:** `{ ref, action }`, where action is done, not today or accept.
  - **`contact`:** `{ who, about?: ref, message? }`.
  - **`look`:** `{ at: now | day, from? }`.
  - **`confirm`:** `{ refs, answer: save | drop }`.

  Every field's type and enumerated values come from `contracts`, with `.describe()` and realistic examples.
- [ ] GT-7 No tool input carries a phrase for code to parse. The only free-text fields are content: `text`, `what` and `message`. A test walks every tool's input schema and fails on any other string field that isn't an id, a cron, a date or an enum.
- [ ] GT-8 No code outside the practice model reads meaning from someone's words. The regex readers are moved under `server/agent/practice-*`:
  - `dayIn`/`daysIn` as phrase readers;
  - `clockWords`;
  - `parseOrder`;
  - the reminder and routine phrase readers;
  - a list name fuzzy-matched from words.

  A Fallow boundary rule fails any import of `server/agent/practice-*` from outside the practice model and its tests.
- [ ] GT-9 Tools are thin. Each tool file validates its input, resolves the building blocks, asks the registry for handlers, runs them and composes the reply. A tool file imports no domain router and no handler, and doesn't name any kind of thing (reminder, sitter, mode, routine, parcel). This is enforced by a Fallow boundary rule (tools may import only the capability interfaces, the registry, the resolvers and `contracts`) and a test that greps tool files for kind names.
- [ ] GT-10 Every tool returns the same shape, `{ done: [{ ref, what }], asked?, error?, say }`. A bad input gets an `error` that says what to send instead, never a thrown exception. Proven by tool tests.

## Capabilities, registry, effects, policy

- [ ] GT-11 The capability interfaces are `Addable`, `Schedulable`, `Changeable`, `Removable`, `Actionable`, `Contactable` and `Viewable`. Each has only the methods its tool needs, and each handler implements only the ones it supports.
- [ ] GT-12 A registry chooses the handler from the fields given and the thing named. The rules are:
  - `status` goes to day status (MOM-1–4).
  - `timesPerWeek` goes to routines (RTN-1–4).
  - `contact` goes to bookings, by the contact's role: a sitter is a booking (PRO-1/2), a shop is a delivery (CAP-9, PRO-5).
  - Anything else with `who` or `notify` goes to reminders (CAP-10).
  - `add` goes to the collection's handler: backlog (CAP-1–5), shop (AUT-1), lists (CAP-6) or contacts.
  - A request that fits no handler, or fits two, gets an `error` naming the fields to change.

  Proven by registry tests. A test also registers a fake handler and calls it through the real tools, with no tool file changed (Open/Closed).
- [ ] GT-13 Each handler lives beside its domain and calls only that domain's tRPC router, as the acting person (CODE-4, CODE-5). The handlers are reminders, day status, routines, bookings, deliveries, backlog, shop, lists and contacts.
- [ ] GT-14 Handlers return side effects as typed `Effect[]` (replan days, notify a person, close a ref, ask a sitter, remember), and one runner applies them. No tool or handler writes to `scope.effects` directly. Proven by a grep test and the existing effects tests.
- [ ] GT-15 One permission policy, `can(actor, channel, capability, handler)`, is the only place PRV-1 and PRV-3 are decided:
  - An email may only `schedule` a delivery.
  - Nothing a person wrote is changed or removed unless a person asked in this message, or tapped it.
  - Only `confirm` saves routines, and never from a photo's words.
  - The domain routers' own checks stay as a second line.

  A table test covers every channel × capability × handler cell.
- [ ] GT-16 A handler may need its things read back before they're saved (routines do). Its `schedule` and `change` keep them waiting, and `confirm` saves or drops them. Nothing is saved before yes (RTN-1). Proven by tool tests.
- [ ] GT-17 Each handler words its own outcomes. One composer joins them so a reply is at most three sentences and keeps a closing question (MOM-9). Proven by unit tests.

## Contacts

- [ ] GT-18 The household domain has a generic `contacts` table: `{ id, name, role, metadata }` with a `contact_identities` table (channel, address).
  - `role` is an `as const` `ContactRole` in `contracts`: sitter, shop, and any other.
  - `metadata` is typed per role in `contracts`: a sitter has known free days.
  - The `sitters` and `sitter_identities` tables are migrated into it by a drizzle-kit migration, with relations declared (CODE-6).
  - Bookings reference a contact id.
- [ ] GT-19 Everything that read sitters reads contacts with the sitter role. That covers the PRO-1 warning and message, PRV-8's allowed recipients, learning and views, and the practice seed. Their existing tests and e2e pass unchanged.
- [ ] GT-20 Contacts can be added and changed by message ("Hannah's a babysitter, she's free Tuesdays") through `add` and `change` on the contacts collection, and they appear in In view. Proven by a tool test and a practice-model test.
- [ ] GT-21 `contact` hands the thing in view to another adult, who gets one message (MOM-6). Contacts who aren't household members can never be sent a message by the agent; only PRO-1's rule messages a sitter. Proven by tool and policy tests.

## Backlog deadlines and tags

- [ ] GT-22 A backlog item's "needed by" is a typed field the model reads when adding ("by Friday lunchtime" becomes a date and time). It's stored on the item, and `server/rules/deadline.ts` reads only that field, never the item's words (CAP-2). The seeded items carry the field. Proven by the deadline tests and the HOU-178 e2e, unchanged.
- [ ] GT-23 Tags come from the model through `add`. The rule-based tag guess (`guessTags`) is kept only for items added without the agent (the Backlog screen) and is documented as such (CAP-3).

## Behaviour kept

- [ ] GT-24 Every existing test of a verification line passes with the same user-facing words. That covers CAP-1–10, MOM-1–10, PRO-1–10, RTN-1–4, PRV-1/3/8, HOME-*, AUT-1 and HOU-*. Test names and inputs may change only where they name an old tool.
- [ ] GT-25 Every Playwright e2e test passes unchanged, apart from tool names.
- [ ] GT-26 The practice model sends only the eight generic tools. Every phrase in `practice/phrases/routing.json` routes as expected, and `scripts/route-check.ts` passes on the practice model.
- [ ] GT-27 `pnpm eval` has cases for every tool:
  - a reminder, a reminder change and a cancel;
  - a slow day, and an away weekend set ahead;
  - "Hannah's doing Thursday";
  - a list add;
  - a backlog item with a "needed by";
  - a routine read back, changed and saved;
  - a hand-over;
  - an order email;
  - "what should I do".

  All pass on the practice model, except cases only a real model can read, which are marked held-out. If the real-model run can't happen (refused key), the PR says so and doesn't claim it.

## Clean-up and docs

- [ ] GT-28 The old tools and their helpers are deleted, and Fallow reports no unused exports, files or dependencies. The old tools are `capture`, `remind`, `change_reminders`, `cancel_reminders`, `shop`, `add_to_list`, `set_mode`, `what_now`, `respond`, `hand_over`, `move_to_tomorrow`, `sitter_booked`, `record_arrival`, `today`, `draft_routines`, `change_routines` and `answer_routines`.
- [ ] GT-29 `AGENTS.md` (still under 60 lines, CODE-9) says that tools are generic capabilities, that a new feature is a new handler (never a new tool), and that `schedule` takes cron.
- [ ] GT-30 `README.md`'s architecture section describes the layers: tools, then registry and policy, then handlers, then domain routers, with resolvers and the effects runner.

## Proof

- [ ] GT-31 `pnpm check` passes. The only exception is FB-2's time limit when run on this container, which CI measures.
- [ ] GT-32 The PR is reviewed by a fresh reviewer, for correctness and security, from only its diff and these lines. Every medium and high finding is fixed, every low is fixed or answered, the fix commits are reviewed once, and all of it is listed in the PR's Review section.
- [ ] GT-33 The journeys are performed on the PR's preview with screenshots:
  - a reminder set, moved and cancelled;
  - a slow day;
  - an away weekend set ahead;
  - "Hannah's doing Thursday" clearing the warning;
  - a list add;
  - a routine read back and saved;
  - "Tom can do it".
