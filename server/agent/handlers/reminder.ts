import { HandlerKind, type LocalDate, type Reminder, type When } from "@household/contracts";
import { CLOSED_WORD, reminderDayWords } from "../../rules/remind.ts";
import { cronWords } from "../../rules/repeat.ts";
import { resolveWhen, retime, WhenProblem } from "../../rules/when.ts";
import { addLocalDays, longDate } from "../../time.ts";
import { Effects } from "../effects.ts";
import { type ChangeArgs, type Ctx, type Handler, type InViewItem, nothingDone, type Outcome, WhoKind } from "../handler.ts";
import { cancelReminder, changeReminder, goneSay, isClosed, remindersInView } from "../reminders.ts";
import { oneLine } from "../in-view.ts";
import { claim } from "../scope.ts";

/**
 * CAP-10 / HOU-174: a reminder someone asks for. It shows on Today and messages the people it is for
 * when it is due. Moved, re-timed or cancelled only when a person asks (PRV-1); done or put off only by
 * a tap (HOU-177, the policy).
 */

const ID = "reminder:";
/** GT-14: a repeating one says so In view, after what it is about. */
const repeats = (r: Reminder) => (r.cron === null ? "" : ` [repeats ${cronWords(r.cron)}]`);
const idOf = (item: InViewItem) => item.id.slice(ID.length);

/**
 * HOU-174 / GT-4: a reminder's In view line: "Wednesday 4 November (2026-11-04) at 09:00: Check BoyBoy's nap",
 * with how often it repeats, and a closed one marked so the house can say what became of it. Its words
 * are kept to one line, so words someone else wrote can't pass for a mark or the next item.
 */
const inViewLine = (r: Reminder, today: LocalDate) =>
  `${reminderDayWords(r.date, today)} (${r.date})${r.time === null ? "" : ` at ${r.time}`}: ${oneLine(r.text)}${isClosed(r) ? ` (${CLOSED_WORD[r.status]})` : ""}${repeats(r)}`;

/** HOU-174: a later entry for the same reminder wins: its day if it gives one, and its time (clock, part of the day, minutes from now or none) whole. */
function mergeWhen(earlier: When | undefined, later: When): When {
  const saysTime = later.at !== undefined || later.part !== undefined || later.inMinutes !== undefined || later.noTime !== undefined;
  if (earlier === undefined || saysTime) return { ...(earlier?.on === undefined ? {} : { on: earlier.on }), ...later };
  return { ...earlier, ...later };
}

/** The reminders named, as they are now (one may have been done or cancelled since the prompt). */
async function current(ctx: Ctx, items: readonly InViewItem[]): Promise<{ item: InViewItem; r: Reminder }[]> {
  const out: { item: InViewItem; r: Reminder }[] = [];
  for (const item of items) {
    const r = await ctx.scope.api.backlog.getReminder({ id: idOf(item) });
    if (r !== null) out.push({ item, r });
  }
  return out;
}

async function schedule(ctx: Ctx, args: Parameters<NonNullable<Handler["schedule"]>>[1]): Promise<Outcome> {
  const { scope, today } = ctx;
  const index = claim(scope, HandlerKind.reminder);
  const people = await scope.rt.system("remind").household.people();
  const ids = args.who === null ? (scope.person === null ? [] : [scope.person]) : args.who.map((w) => w.id);
  if (ids.length === 0 || args.what === undefined) return nothingDone("Who should I remind, and about what?", { error: "A reminder needs what to do and who it is for." });
  const resolved = resolveWhen(args.when, ctx.now, ctx.tz);
  if (!resolved.ok) {
    if (resolved.problem === WhenProblem.badClock) return nothingDone("What time should it be?", { error: resolved.error });
    if (resolved.problem === WhenProblem.gone) return nothingDone(`${resolved.time ?? "That"} has already gone today. Say a later time, or tomorrow.`, { error: `${resolved.time ?? "That"} has already gone today; nothing was set.` });
    return nothingDone("When should it be?", { error: resolved.error });
  }
  const { date, time, cron } = resolved.when;
  const reminder = await scope.api.backlog.remind({ text: args.what, for: ids, date, time, ...(cron === null ? {} : { cron }), createdVia: scope.channel, sourceMessage: scope.messageId, index });
  const effects = [today, addLocalDays(today, 1)].filter((d) => d <= reminder.date).map(Effects.replan);
  const names = reminder.for.map((id) => (id === scope.person ? "you" : (people.find((p) => p.id === id)?.name ?? id)));
  const whom = names.length <= 1 ? (names[0] ?? "you") : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
  const day = reminder.date === today ? "today" : reminder.date === addLocalDays(today, 1) ? "tomorrow" : longDate(reminder.date);
  const done = [{ ref: null, kind: HandlerKind.reminder, what: reminder.text }];
  const data = { id: reminder.id, date: reminder.date, time: reminder.time, cron: reminder.cron, assumed: resolved.when.assumed };
  // GT-14: a repeating one says how often, and when the first is.
  if (reminder.cron !== null) return { done, data, effects, say: `I'll remind ${whom} ${cronWords(reminder.cron)}: ${reminder.text}. The first is ${day === "today" || day === "tomorrow" ? day : longDate(reminder.date)}.` };
  if (reminder.time === null) return { done, data, effects, say: `I'll remind ${whom}: ${reminder.text}. ${day === "today" ? "It's on Today for the rest of the day." : `It'll be on the home screen ${day}.`}` };
  return { done, data, effects, say: `I'll remind ${whom} at ${reminder.time} ${day}: ${reminder.text}.` };
}

async function change(ctx: Ctx, changes: ChangeArgs[]): Promise<Outcome> {
  // Two entries for one reminder are one change: worked out apart, the second would undo the first.
  const merged: { item: InViewItem; when: When }[] = [];
  for (const c of changes) {
    const i = merged.findIndex((m) => m.item.n === c.item.n);
    if (c.when === undefined) continue;
    if (i === -1) merged.push({ item: c.item, when: c.when });
    else merged[i] = { item: c.item, when: mergeWhen(merged[i]?.when, c.when) };
  }
  const found = await current(ctx, merged.map((m) => m.item));
  const says: string[] = [];
  const done: Outcome["done"] = [];
  const effects: NonNullable<Outcome["effects"]> = [];
  const gone: Parameters<typeof goneSay>[0][number][] = [];
  for (const { item, r } of found) {
    if (isClosed(r)) {
      gone.push(r);
      continue;
    }
    const when = merged.find((m) => m.item.n === item.n)?.when ?? {};
    const to = retime(when, r, ctx.now, ctx.tz);
    if (to === null || (!to.ok && to.problem !== WhenProblem.gone)) {
      says.push(`What time should "${r.text}" be?`);
      continue;
    }
    const result = await changeReminder(ctx.scope, r, to.ok ? { date: to.when.date, time: to.when.time } : { date: to.date, time: to.time });
    says.push(result.say);
    effects.push(...result.effects);
    if (result.changed) done.push({ ref: item.n, kind: HandlerKind.reminder, what: r.text });
  }
  if (gone.length > 0) says.push(goneSay(gone, ctx.today, says.length > 0));
  return { done, effects, say: says.join(" ") };
}

async function remove(ctx: Ctx, items: InViewItem[]): Promise<Outcome> {
  const found = await current(ctx, items);
  const closed = found.map((f) => f.r).filter(isClosed);
  const says: string[] = [];
  const done: Outcome["done"] = [];
  const effects: NonNullable<Outcome["effects"]> = [];
  for (const { item, r } of found.filter((f) => !isClosed(f.r))) {
    const result = await cancelReminder(ctx.scope, r);
    says.push(result.say);
    effects.push(...result.effects);
    if (result.cancelled) done.push({ ref: item.n, kind: HandlerKind.reminder, what: r.text });
  }
  if (closed.length > 0) says.push(goneSay(closed, ctx.today, says.length > 0));
  return { done, effects, say: says.join(" ") };
}

export const reminderHandler: Handler = {
  kind: HandlerKind.reminder,
  section: "Reminders",
  accepts: [WhoKind.adult],
  describe: {
    schedule:
      "a reminder someone asks for: 'remind me to…', 'remind us to… tonight', 'remind Tom to… at 8', 'don't let me forget to… tomorrow', 'remind us later'. Never a backlog item. what is the thing to do in their words without 'remind me to'; who is 'me', 'us', or the adults' numbers. With no when it is later today. For one that repeats at a fixed time ('every Monday at 7') give when.cron only.",
    change:
      "a reminder In view, only when they ask to move or re-time it ('make the BoyBoy reminder 7:30', 'move that reminder to Thursday'); never set a second one instead. A day alone keeps its time, a time alone keeps its day, when.noTime takes its time off. One done or cancelled is said so, and nothing else is changed in its place.",
    remove: "a reminder In view they ask to cancel or delete ('cancel the 9 o'clock BoyBoy reminder', 'delete that reminder').",
    act: "never: a reminder is done or put off only by a tap on it.",
  },
  examples: {
    schedule: [
      { kind: HandlerKind.reminder, what: "Call the dentist", when: { on: "tomorrow", part: "morning" } },
      { kind: HandlerKind.reminder, what: "Put the bins out", who: ["us"], when: { part: "tonight", at: { hour: 8 } } },
      { kind: HandlerKind.reminder, what: "Check BoyBoy's lunchtime nap", when: { on: "wed", at: { hour: 7, minute: 30 } } },
      { kind: HandlerKind.reminder, what: "Take the washing out", when: { inMinutes: 60 } },
      { kind: HandlerKind.reminder, what: "Put the bins out", when: { cron: "0 7 * * 1" } },
    ],
    change: [{ changes: [{ ref: 4, when: { at: { hour: 7, minute: 30 } } }] }, { changes: [{ ref: 5, when: { on: "thu" } }] }],
    remove: [{ refs: [4] }],
  },
  async inView(ctx) {
    const listed = await remindersInView(ctx.scope.rt.system("job").backlog, ctx.today, ctx.scope.about);
    return listed.map((r) => ({ id: `${ID}${r.id}`, line: inViewLine(r, ctx.today), about: ctx.scope.about === `${ID}${r.id}` }));
  },
  schedule,
  change,
  remove,
};
