import { createTool } from "@mastra/core/tools";
import {
  ActionKind,
  type AnswerRoutinesInput,
  type BacklogTag,
  type CancelRemindersInput,
  type ChangeRemindersInput,
  type ChangeRoutinesInput,
  Channel,
  type DraftRoutinesInput,
  Limits,
  ListWriteOutcome,
  LongTool,
  type ModeKind as Mode,
  ModeKind,
  ModeLabel,
  type Reminder,
  type ReminderChangeFromWords,
  type RemindFromWordsInput,
  type Routine,
  RoutineAnswer,
  type RoutineChangeFromWords,
  Urgency,
  zActionKind,
  zAnswerRoutinesInput,
  zBacklogTag,
  zCancelRemindersInput,
  zChangeRemindersInput,
  zChangeRoutinesInput,
  zDraftRoutinesInput,
  zRemindFromWordsInput,
} from "@household/contracts";
import { z } from "zod";
import { gatherFacts, oneThingCandidates } from "../planner/gather.ts";
import { placedWords, placeWeek } from "../planner/sessions.ts";
import { inQuietHours } from "../rules/budget.ts";
import { adultsOf, contextLine, eventsOn } from "../rules/day.ts";
import { parseOrder } from "../rules/orders.ts";
import { reminderFor, retimeFromWords, whenFromWords } from "../rules/remind.ts";
import { changeFromWords, routineFromWords, routinesWords, routineTitles, routineWords, waitingSince } from "../rules/routine.ts";
import { guessTags } from "../rules/tags.ts";
import { dayIn, daysIn } from "../rules/day-words.ts";
import { addLocalDays, atLocal, clock, localDate, localTime, longDate, startOfLocalDay } from "../time.ts";
import { cancelReminder, changeReminder, goneSay, isClosed, openListWords, remindersInView } from "./reminders.ts";
import { respond, subjectFor } from "./respond.ts";
import type { JobScope } from "./scope.ts";

// limit: defaultQuietStartHour
// limit: defaultQuietEndHour
const personDefaults = { quietStartHour: Limits.defaultQuietStartHour.value, quietEndHour: Limits.defaultQuietEndHour.value };

const NOTHING_PRESSING = { title: "Nothing pressing today", why: "No rule, calendar entry or quick backlog job needs doing now." } as const;

/** HOU-174: a later entry for the same reminder wins: its day if it gives one, and its time (clock, part of the day, minutes from now or none) whole. */
function mergeChange(earlier: ReminderChangeFromWords | undefined, later: ReminderChangeFromWords): ReminderChangeFromWords {
  const saysTime = later.clock !== undefined || later.partOfDay !== undefined || later.inMinutes !== undefined || later.noTime !== undefined;
  if (earlier === undefined || saysTime) return { ...(earlier?.day === undefined ? {} : { day: earlier.day }), ...later };
  return { ...earlier, ...later };
}

/**
 * HOU-177 (PRV-1): Done and Not now on a reminder are only ever a person's tap. By message, a reminder
 * changes only through change_reminders or cancel_reminders, which take the one the person named by its number.
 */
export const TAP_A_REMINDER = "Nothing was changed: a reminder is done or put off by tapping it. Ask to change its time or cancel it instead.";

/** RTN-1: the question that follows what the house understood, or a change to it. */
const saveOrChange = (n: number) => `Shall I save ${n === 1 ? "it" : "them"}, or is there anything to change?`;

/** RTN-1: the routines waiting, numbered as change_routines names them: "1. Workout; 2. MTB". */
const numbered = (waiting: readonly Routine[]) => waiting.map((r, i) => `${i + 1}. ${r.title}`).join("; ");

/** The household's tools. Each runs as the agent actor for this job's person (PRV-1 is enforced by the routers). */
export function houseTools(scope: JobScope) {
  const { rt, api } = scope;
  const tz = rt.timeZone;
  const today = () => localDate(rt.ports.clock.now(), tz);
  const record = <I, O>(tool: string, fn: (input: I) => Promise<O>) => async (input: I): Promise<O> => {
    const output = await fn(input);
    scope.toolCalls.push({ tool, input, output });
    return output;
  };
  const replanToday = () => {
    if (!scope.effects.replan.includes(today())) scope.effects.replan.push(today());
  };

  // HOU-148: each capture claims its position before awaiting anything, so captures the model makes
  // in parallel for one message get distinct positions (a retried job builds a fresh counter).
  let captures = 0;
  const capture = createTool({
    id: "capture",
    description: "Put a thought on the shared backlog: a job with no date, including fixing, setting up, booking or buying anything that is not groceries ('get the printer working', 'buy a new kettle'). One sentence is one item unless it clearly lists separate jobs. Guess tags for what it needs.",
    inputSchema: z.object({ text: z.string().min(1), tags: z.array(zBacklogTag).optional() }),
    execute: record("capture", async (input: { text: string; tags?: BacklogTag[] | undefined }) => {
      const index = captures++;
      const hints = await rt.system("tags").household.tagHints();
      const tags = input.tags !== undefined && input.tags.length > 0 ? input.tags : guessTags(input.text, hints);
      const item = await api.backlog.create({ text: input.text, tags, createdVia: scope.channel, sourceMessage: scope.messageId, index });
      // HOU-149: today's plan says whether the backlog is empty ("Getting started"), so redraw it now.
      replanToday();
      return { id: item.id, tags: item.tags, say: `Added to the backlog: ${item.text}.` };
    }),
  });

  /**
   * CAP-10: a reminder someone asks for. The model reads when and who from their words into typed fields
   * (contracts `zRemindFromWordsInput`); rules turn those into a day and time (server/rules/remind.ts)
   * and find the people. It shows on Today, and messages the people named when it is due.
   */
  let reminders = 0;
  const remind = createTool({
    id: "remind",
    description: [
      "Sets a reminder someone asks for: 'remind me to…', 'remind us to… tonight', 'remind Tom to… at 8', 'don't let me forget to… tomorrow', 'remind us later'. Never capture a reminder.",
      "text is the thing to do in their words, without 'remind me to'. for is who: 'me', 'us' for every adult, or the adults' names.",
      "Read when from their words into the fields: day (today, tomorrow, a weekday, or a date they named), clock (the hour and minutes as said, am or pm only if said), partOfDay (morning, midday, afternoon, evening, tonight), or inMinutes for 'in an hour'. Leave out what they didn't say: with nothing it is later today, on Today until the end of the day.",
      "The house works out the time from these: 'at 8' with no am or pm is the next 8 o'clock still to come, 'tonight' is 20:00, 'morning' 09:00. It says what it set; a time already gone today is refused, and you ask for a later one.",
    ].join(" "),
    inputSchema: zRemindFromWordsInput,
    inputExamples: [
      { input: { text: "Call the dentist", day: "tomorrow", partOfDay: "morning" } },
      { input: { text: "Put the bins out", for: ["us"], partOfDay: "tonight", clock: { hour: 8 } } },
      { input: { text: "Check BoyBoy's lunchtime nap", day: "wed", clock: { hour: 7, minute: 30 } } },
      { input: { text: "Take the washing out", inMinutes: 60 } },
    ],
    execute: record("remind", async (input: RemindFromWordsInput) => {
      const index = reminders++;
      const now = rt.ports.clock.now();
      const date = today();
      const people = await rt.system("remind").household.people();
      const who = reminderFor(input.for ?? ["me"], scope.person, people);
      const others = adultsOf(people).map((p) => p.name);
      if (who.unknown.length > 0 || who.ids.length === 0) return { set: false, error: `Not one of the house's adults: ${who.unknown.join(", ")}.`, say: `Who should I remind? I can remind ${others.join(", ").replace(/, ([^,]*)$/, " or $1")}, or "us" for everyone.` };
      const when = whenFromWords(input, now, tz);
      if (when === null) return { set: false, error: "That clock time can't be: an hour from 1 to 12 with am or pm, or 0 to 23 without.", say: "What time should it be?" };
      if (when.date < date || (when.date === date && when.time !== null && when.time <= localTime(now, tz)))
        return { set: false, error: `${when.time ?? "That"} has already gone today; nothing was set.`, say: `${when.time ?? "That"} has already gone today. Say a later time, or tomorrow.` };
      const reminder = await api.backlog.remind({ text: input.text, for: who.ids, date: when.date, time: when.time, createdVia: scope.channel, sourceMessage: scope.messageId, index });
      for (const d of [date, addLocalDays(date, 1)]) if (d <= reminder.date && !scope.effects.replan.includes(d)) scope.effects.replan.push(d);
      const names = reminder.for.map((id) => (id === scope.person ? "you" : (people.find((p) => p.id === id)?.name ?? id)));
      const whom = names.length <= 1 ? (names[0] ?? "you") : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
      const day = reminder.date === date ? "today" : reminder.date === addLocalDays(date, 1) ? "tomorrow" : longDate(reminder.date);
      if (reminder.time === null) return { set: true, id: reminder.id, date: reminder.date, time: null, say: `I'll remind ${whom}: ${reminder.text}. ${day === "today" ? "It's on Today for the rest of the day." : `It'll be on the home screen ${day}.`}` };
      return { set: true, id: reminder.id, date: reminder.date, time: reminder.time, say: `I'll remind ${whom} at ${reminder.time} ${day}: ${reminder.text}.` };
    }),
  });

  // PRV-1: an email carries words someone else wrote (an order, a forward), never the person's own ask,
  // so no email changes or cancels a reminder.
  const fromEmail = () => scope.channel === Channel.email;
  /** HOU-174: the reminders the prompt numbered for this message, and the asking sentence when a number isn't one of them. */
  const listed = async (): Promise<(Reminder | undefined)[]> => {
    const shown = scope.remindersShown;
    if (shown === null) return remindersInView(api.backlog, today(), scope.about);
    // As they are now (one may have been done or cancelled since), in the prompt's numbering.
    return Promise.all(shown.map(async (id) => (await api.backlog.getReminder({ id })) ?? undefined));
  };
  const notListed = (numbers: readonly number[], all: readonly (Reminder | undefined)[]) => {
    const open = all.flatMap((r) => (r === undefined || isClosed(r) ? [] : [r]));
    return {
      error: `No reminder numbered ${numbers.join(", ")} is in 'Reminders coming up', so nothing was done for ${numbers.length === 1 ? "it" : "them"}. Ask which one they mean.`,
      say: open.length > 0 ? `I couldn't tell which reminder you mean. Coming up: ${openListWords(open, today())}.` : "There are no reminders coming up.",
    };
  };

  /**
   * HOU-174: move, re-time or cancel reminders, only when a person asks to (PRV-1). The model names each
   * by its number in "Reminders coming up" and reads the new day or time into typed fields; rules give
   * the time. One already done or cancelled is said so, and nothing else is changed in its place.
   */
  const changeRemindersTool = createTool({
    id: "change_reminders",
    description: [
      "Only when someone explicitly asks to move, re-time or change reminders they have: 'make the BoyBoy reminder 7:30', 'move that reminder to Thursday', 'make it earlier, 730'. Never on your own initiative, and never set a second reminder instead.",
      "Name each by its number in 'Reminders coming up' (the one marked (About) for 'this' or 'that one'), and give only what changes: a day alone keeps its time, a time alone keeps its day, noTime takes its time off.",
      "If you can't tell which one they mean, or several fit, ask them which instead of calling this. One marked done, on the Backlog or cancelled is said so, and nothing is changed.",
    ].join(" "),
    inputSchema: zChangeRemindersInput,
    inputExamples: [
      { input: { changes: [{ reminder: 2, clock: { hour: 7, minute: 30 } }] } },
      { input: { changes: [{ reminder: 1, day: "thu" }] } },
      { input: { changes: [{ reminder: 3, day: "tomorrow", partOfDay: "morning" }, { reminder: 4, noTime: true }] } },
    ],
    execute: record("change_reminders", async (input: ChangeRemindersInput) => {
      if (fromEmail()) return { changed: [], say: "" };
      const all = await listed();
      // Two entries for one reminder are one change: worked out apart, the second would undo the first.
      const merged: ChangeRemindersInput["changes"] = [];
      for (const c of input.changes) {
        const i = merged.findIndex((m) => m.reminder === c.reminder);
        if (i === -1) merged.push(c);
        else merged[i] = mergeChange(merged[i], c);
      }
      const unknown = merged.filter((c) => all[c.reminder - 1] === undefined).map((c) => c.reminder);
      if (unknown.length > 0 && unknown.length === merged.length) return { changed: [], ...notListed(unknown, all) };
      const says: string[] = [];
      const changed: { reminder: number; changed: boolean }[] = [];
      const gone: Parameters<typeof goneSay>[0][number][] = [];
      for (const c of merged) {
        const r = all[c.reminder - 1];
        if (r === undefined) continue;
        if (isClosed(r)) {
          gone.push(r);
          continue;
        }
        const { reminder: n, ...when } = c;
        const to = retimeFromWords(when, r, rt.ports.clock.now(), tz);
        if (to === null) {
          says.push(`What time should "${r.text}" be?`);
          changed.push({ reminder: n, changed: false });
          continue;
        }
        const result = await changeReminder(scope, r, to);
        says.push(result.say);
        changed.push({ reminder: n, changed: result.changed });
      }
      if (gone.length > 0) says.push(goneSay(gone, today(), says.length > 0));
      const missed = unknown.length === 0 ? {} : { error: notListed(unknown, all).error };
      return { changed, ...missed, say: says.join(" ") };
    }),
  });
  const cancelRemindersTool = createTool({
    id: "cancel_reminders",
    description: [
      "Only when someone explicitly asks to cancel, delete or stop reminders they have: 'cancel the 9 o'clock BoyBoy reminder', 'delete that reminder', 'I don't need the dentist reminder'. Never on your own initiative.",
      "Name each by its number in 'Reminders coming up' (the one marked (About) for 'this' or 'that one'). If you can't tell which they mean, or several fit, ask them instead of calling this.",
    ].join(" "),
    inputSchema: zCancelRemindersInput,
    inputExamples: [{ input: { reminders: [1] } }, { input: { reminders: [2, 3] } }],
    execute: record("cancel_reminders", async (input: CancelRemindersInput) => {
      if (fromEmail()) return { cancelled: [], say: "" };
      const all = await listed();
      const numbers = [...new Set(input.reminders)];
      const unknown = numbers.filter((n) => all[n - 1] === undefined);
      if (unknown.length === numbers.length) return { cancelled: [], ...notListed(unknown, all) };
      const chosen = numbers.flatMap((n) => {
        const r = all[n - 1];
        return r === undefined ? [] : [{ n, r }];
      });
      const closed = chosen.map((c) => c.r).filter(isClosed);
      const says: string[] = [];
      const cancelled: number[] = [];
      for (const { n, r } of chosen.filter((c) => !isClosed(c.r))) {
        const result = await cancelReminder(scope, r);
        says.push(result.say);
        if (result.cancelled) cancelled.push(n);
      }
      if (closed.length > 0) says.push(goneSay(closed, today(), says.length > 0));
      const missed = unknown.length === 0 ? {} : { error: notListed(unknown, all).error };
      return { cancelled, ...missed, say: says.join(" ") };
    }),
  });

  const shop = createTool({
    id: "shop",
    description: "Groceries for the weekly supermarket shop ('we're out of oat milk and bread'), one item each. Never a job, a repair or a set-up, and never pieces of a sentence about something to do: that is capture.",
    inputSchema: z.object({ items: z.array(z.string().min(1)).min(1) }),
    execute: record("shop", async (input: { items: string[] }) => {
      const ids: string[] = [];
      for (const item of input.items) {
        const request = await api.shopping.request({ item, sourceMessage: `${scope.messageId}:${item}` });
        scope.effects.long.push({ tool: LongTool.shop, requestId: request.id, sku: null });
        ids.push(request.id);
      }
      // HOU-148: with no helper connected nothing will be looked for, so it says the request is saved.
      if (!rt.ports.shopping.connected) return { requests: ids, added: false, saved: true, say: `Saved ${input.items.join(" and ")} for when shopping is connected.` };
      // Nothing is in the basket yet: the helper adds it afterwards, or asks if there's no exact match (AUT-3).
      return { requests: ids, added: false, say: `I'll put ${input.items.join(" and ")} in the next shop. The home screen will show which product once it's in.` };
    }),
  });

  /**
   * CAP-6: add one item to a shared list in the lists domain. The router lets a job only add, from the
   * message it is handling (PRV-1); it never creates a list or changes what is already there.
   */
  const addToList = createTool({
    id: "add_to_list",
    description: "Add one item to one of the household's shared lists, named by the person: 'add batteries to the shopping list', 'add wrapping paper to the presents list'. Groceries with no list named ('we're out of oat milk', 'add it to the shop') go to shop instead.",
    inputSchema: z.object({ list: z.string(), item: z.string().min(1) }),
    execute: record("add_to_list", async (input: { list: string; item: string }) => {
      const wanted = input.list.trim().toLowerCase().replace(/\s+list$/, "");
      const lists = await api.lists.list();
      const match = lists.find((l) => l.name.toLowerCase() === wanted) ?? lists.find((l) => l.name.toLowerCase().includes(wanted));
      if (match === undefined) return { say: `There's no ${input.list} list. You can start one on the Lists screen.` };
      const result = await api.lists.addItem({ listId: match.id, text: input.item, sourceMessage: scope.messageId });
      if (result.outcome === ListWriteOutcome.duplicate) return { id: result.item.id, say: `${result.item.text} is already on ${match.name}${result.item.checked ? ", ticked" : ""}.` };
      return { id: result.item.id, say: `Added ${result.item.text} to ${match.name}.` };
    }),
  });

  const setMode = createTool({
    id: "set_mode",
    description:
      "Set the house's day: slow, sick, away or normal. Applies to the whole house. With no `from` it starts now and lasts until midnight. For a later day or days ('we're away this weekend', 'slow day on Friday', 'not away on Saturday after all'), give `from` (the first day: 'Friday', 'this weekend', '7 November') and, for more than one day, `until` (the last day). `until` alone extends from now ('until tomorrow').",
    inputSchema: z.object({ mode: z.enum(ModeKind), from: z.string().nullable().optional(), until: z.string().nullable().optional() }),
    execute: record("set_mode", async (input: { mode: Mode; from?: string | null | undefined; until?: string | null | undefined }) => {
      const now = rt.ports.clock.now();
      const date = today();
      const untilPhrase = input.until ?? null;
      // HOU-156: the days it covers, read with the same rules as any other day (server/rules/when.ts).
      const span = input.from === null || input.from === undefined ? { from: date, to: date } : daysIn(input.from, date);
      // "from Saturday until Monday": the last day is the next one on or after the first.
      const last = span === null ? null : untilPhrase === null ? span.to : (daysIn(untilPhrase, span.from)?.to ?? null);
      if (span === null || last === null || last < span.from) return { say: "Which day do you mean? Say a day, like Saturday or 7 November." };
      const ahead = span.from > date;
      const startsAt = ahead ? startOfLocalDay(span.from, tz) : now;
      // Every mode, normal included, clears to the midnight after its last day; a mode set ahead that
      // runs past it carries on from there (the household router keeps its later days).
      const endsAt = startOfLocalDay(addLocalDays(last, 1), tz);
      await api.household.setMode({ mode: input.mode, ...(ahead ? { startsAt: startsAt.toISOString() } : {}), endsAt: endsAt.toISOString() });
      // Today and tomorrow have saved plans the home screen shows; later days are planned the morning before.
      for (const d of [date, addLocalDays(date, 1)]) if (d >= span.from && d <= last && !scope.effects.replan.includes(d)) scope.effects.replan.push(d);
      if (!ahead) {
        // HOU-156: a mode set ahead that carries on afterwards is said, so nobody thinks it went.
        const next = addLocalDays(last, 1);
        const noon = atLocal(next, 12, 0, tz).toISOString();
        const later = (await api.household.modesBetween({ from: noon, to: noon })).find((m) => m.mode !== ModeKind.normal && m.startsAt <= noon);
        const still = later === undefined ? "" : ` ${last === date ? "Tomorrow" : longDate(next)} is still ${ModeLabel[later.mode].toLowerCase()}.`;
        if (input.mode === ModeKind.normal) return { say: `Back to a normal day.${still}` };
        const until = last === date ? "midnight" : last === addLocalDays(date, 1) ? "the end of tomorrow" : `the end of ${longDate(last)}`;
        return { say: `${ModeLabel[input.mode]} until ${until}. I've made today smaller.${still}` };
      }
      const days = span.from === last ? longDate(span.from) : `${longDate(span.from)} to ${longDate(last)}`;
      if (input.mode === ModeKind.normal) return { say: `${days}: back to normal days.` };
      return { say: `${ModeLabel[input.mode]}: ${days}. I'll make ${span.from === last ? "that day" : "those days"} smaller.` };
    }),
  });

  const whatNow = createTool({
    id: "what_now",
    description: "The one thing worth doing now, with its reason. Use it for 'if I do one thing, what should it be?'. Answer with that one thing; never a list, never a question.",
    inputSchema: z.object({}),
    execute: record("what_now", async () => {
      const date = today();
      const facts = await gatherFacts(rt, date, 2);
      const closed = new Set((await api.plans.responsesOn({ date })).map((r) => r.ref));
      const now = rt.ports.clock.now();
      const [first] = await oneThingCandidates(rt, facts, date, now, closed, scope.person);
      // HOU-149: the thin-house fallback waits out the asker's quiet hours (PRO-7); nobody should be told to ring someone at 11pm.
      const quiet = inQuietHours(scope.person === null ? personDefaults : await rt.system("what-now").household.personSettings({ person: scope.person }), now, tz);
      const best = first?.fallback === true && quiet ? undefined : first;
      // HOU-149: a thin house still gets one plain answer, never an error or a list.
      if (best === undefined) return { ref: null, title: NOTHING_PRESSING.title, why: NOTHING_PRESSING.why, say: `${NOTHING_PRESSING.title}. ${NOTHING_PRESSING.why}` };
      return { ref: best.ref, title: best.title, why: best.why, say: `${best.title}. ${best.why}` };
    }),
  });

  const respondTool = createTool({
    id: "respond",
    description: "Done, not today, snooze or accept on something on the screen, by its ref. Never on a reminder: use change_reminders or cancel_reminders when someone asks.",
    // HOU-174: a reminder's Change time and Delete are a person's tap, or change_reminders / cancel_reminders; never this.
    inputSchema: z.object({ ref: z.string(), action: zActionKind.exclude([ActionKind.retime, ActionKind.cancel]), value: z.string().nullable().optional() }),
    execute: record("respond", async (input: { ref: string; action: ActionKind; value?: string | null | undefined }) => {
      if (input.ref.startsWith("reminder:")) return { say: TAP_A_REMINDER };
      return { say: await respond(scope, input.ref, input.action, input.value ?? null) };
    }),
  });

  const handOver = createTool({
    id: "hand_over",
    description: "Give the thing being talked about to the other adult. They get one message about it.",
    inputSchema: z.object({ ref: z.string().nullable(), to: z.string() }),
    execute: record("hand_over", async (input: { ref: string | null; to: string }) => {
      if (input.ref === null) return { say: "Tap the thing you mean first, then tell me who's doing it." };
      const people = await rt.system("hand-over").household.people();
      const to = adultsOf(people).find((p) => p.name.toLowerCase() === input.to.toLowerCase() || p.id === input.to.toLowerCase());
      if (to === undefined || to.id === scope.person) return { say: `I can only hand things to ${adultsOf(people).filter((p) => p.id !== scope.person).map((p) => p.name).join(" or ")}.` };
      const date = today();
      const title = await subjectFor(scope, input.ref, date);
      await api.plans.handOver({ ref: input.ref, title, to: to.id });
      scope.effects.closeRefs.push({ ref: input.ref, status: "dismissed" });
      const from = people.find((p) => p.id === scope.person)?.name ?? "Someone";
      scope.effects.notify.push({
        person: to.id,
        message: `${from} handed this to you: ${title}`,
        urgency: Urgency.urgent,
        actions: [
          { kind: ActionKind.done, label: "Done", ref: input.ref },
          { kind: ActionKind.notToday, label: "Not today", ref: input.ref },
        ],
        key: `handover:${input.ref}:${date}`,
        countsTowardsBudget: true,
      });
      replanToday();
      return { say: `Okay, ${to.name} has it now, with one message about it.` };
    }),
  });

  const moveToTomorrow = createTool({
    id: "move_to_tomorrow",
    description: "Move the thing being talked about to tomorrow (a snooze). Works on whatever was tapped, so 'this' needs no explanation.",
    inputSchema: z.object({ ref: z.string().nullable() }),
    execute: record("move_to_tomorrow", async (input: { ref: string | null }) => {
      if (input.ref === null) return { say: "Tap the thing you mean first." };
      if (input.ref.startsWith("reminder:")) return { say: TAP_A_REMINDER };
      await respond(scope, input.ref, ActionKind.snooze, addLocalDays(today(), 1));
      return { say: `Moved "${await subjectFor(scope, input.ref, today())}" to tomorrow.` };
    }),
  });

  const sitterBooked = createTool({
    id: "sitter_booked",
    description: "A named babysitter is booked for a day (e.g. 'Hannah's doing Thursday').",
    inputSchema: z.object({ sitter: z.string(), when: z.string().describe("The day, as they said it: 'Tuesday', 'tomorrow', or a date like 'Tuesday 3 November'.") }),
    execute: record("sitter_booked", async (input: { sitter: string; when: string }) => {
      const date = dayIn(input.when, today());
      // PRO-2: never guess the day; a booking on the wrong day leaves the real night uncovered.
      if (date === null) return { booked: false, say: `Which day is ${input.sitter} doing? I couldn't tell from "${input.when}".` };
      const booking = await api.household.recordSitterBooking({ sitter: input.sitter, date });
      scope.effects.closeRefs.push({ ref: `sitter:${date}`, status: "done" });
      replanToday();
      return { booked: true, say: `Great, ${booking.sitter} is down for ${longDate(date)}.` };
    }),
  });

  const recordArrival = createTool({
    id: "record_arrival",
    description: "An order confirmation email: record the shop and expected day (and whether someone must be in). Keep nothing else.",
    inputSchema: z.object({ email: z.string().optional(), shop: z.string().optional(), expectedDate: z.string().optional(), window: z.string().nullable().optional(), needsSomeoneIn: z.boolean().optional() }),
    execute: record("record_arrival", async (input: { email?: string | undefined; shop?: string | undefined; expectedDate?: string | undefined; window?: string | null | undefined; needsSomeoneIn?: boolean | undefined }) => {
      const parsed = input.email === undefined ? null : parseOrder(input.email, today());
      const shopName = input.shop ?? parsed?.shop;
      const expectedDate = input.expectedDate ?? parsed?.expectedDate;
      if (shopName === undefined || expectedDate === undefined) return { recorded: false, say: "" };
      const arrival = await api.parcels.record({ shop: shopName, expectedDate, window: input.window ?? parsed?.window ?? null, needsSomeoneIn: input.needsSomeoneIn ?? parsed?.needsSomeoneIn ?? false, person: scope.person, sourceKey: scope.messageId });
      for (const d of [arrival.expectedDate, addLocalDays(arrival.expectedDate, -1)]) if (!scope.effects.replan.includes(d)) scope.effects.replan.push(d);
      return { recorded: true, shop: arrival.shop, expectedDate: arrival.expectedDate, say: `${arrival.shop} is arriving ${longDate(arrival.expectedDate)}.` };
    }),
  });

  const todayTool = createTool({
    id: "today",
    description: "What today looks like: the context line and what's next on the calendar.",
    inputSchema: z.object({}),
    execute: record("today", async () => {
      const date = today();
      const facts = await gatherFacts(rt, date, 1);
      const now = rt.ports.clock.now();
      const next = eventsOn(facts, date).find((e) => new Date(e.start) > now);
      const nextText = next === undefined ? "Nothing else on the calendar today." : `Next: ${next.title} at ${clock(next.start, tz)}.`;
      return { say: `${contextLine(facts, date, now)}. ${nextText}` };
    }),
  });

  /**
   * RTN-1: this person's routines waiting for a reply, as the chat read them back. Never ones this
   * message asked for: those are read back first, and only a later reply saves, changes or drops them.
   */
  const waitingRoutines = async () => {
    if (scope.person === null) return [];
    const waiting = await api.backlog.pendingRoutines({ owner: scope.person, since: waitingSince(today(), tz) });
    return waiting.filter((r) => r.sourceMessage !== scope.messageId);
  };
  const NOTHING_WAITING = "There's nothing waiting to be saved. Tell me what you'd like to do regularly and I'll schedule it.";
  // A photo's words are never a yes, a no or a change: only the person's own reply is (RTN-1).
  const PHOTO_IS_NOT_A_REPLY = "I've read the photo, but it can't answer for you: reply in the chat to save, change or drop what's waiting.";

  /**
   * RTN-1: things someone wants to do regularly for themselves, read by the model into typed parts
   * (contracts `zRoutineFromWords`). Code fills in what they didn't say and keeps each part within a
   * session's bounds (server/rules/routine.ts). Kept as drafts and read back in the chat; nothing is
   * saved until the person says yes (answer_routines).
   */
  const draftRoutines = createTool({
    id: "draft_routines",
    description: [
      "Drafts routines: things one person wants to do regularly for themselves (guitar practice, bike rides, a training plan), from their message or a photo of a written list or plan they ask you to schedule.",
      "One entry per routine, with only the parts they said or wrote: leave timesPerWeek or minutes out when not given, and the house assumes once a week and 30 minutes and says so. Never invent a part.",
      "The house reads the drafts back; nothing is saved until they answer (answer_routines), and they can change any part first (change_routines).",
      "Not for one-off jobs (capture), reminders (remind), or changes to routines already waiting (change_routines).",
    ].join(" "),
    inputSchema: zDraftRoutinesInput,
    inputExamples: [
      { input: { routines: [{ title: "Guitar practice", timesPerWeek: 3, minutes: 30 }] } },
      { input: { routines: [{ title: "MTB", timesPerWeek: 2, minutes: 90, days: ["mon", "wed", "fri", "sat", "sun"] }, { title: "Fingerboard" }] } },
      { input: { routines: [{ title: "Long ride", minutes: 180, days: ["sat", "sun"], conditions: ["daylight", "dry"] }, { title: "Stretching", timesPerWeek: 7, minutes: 15 }] } },
    ],
    execute: record("draft_routines", async (input: DraftRoutinesInput) => {
      // PRV-1: an email carries someone else's words, never a person's own ask.
      if (scope.person === null || fromEmail()) return { drafted: [], say: "" };
      const kept = input.routines.map(routineFromWords);
      const drafts = await api.backlog.draftRoutines({ routines: kept.map((k) => k.parts), createdVia: scope.channel, sourceMessage: scope.messageId });
      return {
        drafted: drafts.map((d, i) => ({ routine: i + 1, title: d.title, readBack: routineWords(d), assumed: kept[i]?.assumed ?? [], notes: kept[i]?.notes ?? [] })),
        say: `Here's what I understood: ${routinesWords(drafts)}. ${saveOrChange(drafts.length)}`,
      };
    }),
  });

  /** RTN-1: changes to routines waiting to be saved, read by the model into typed parts, several at once. */
  const changeRoutines = createTool({
    id: "change_routines",
    description: [
      "Changes routines listed under 'Routines waiting to save', when the person changes any part of them before saying yes.",
      "One entry per routine they change, all in one call: a message changing three routines is one call with three entries.",
      "Each entry names the routine by its number in that list (match the name they used, even misheard or misspelt: 'Mum' for 'MTB') and gives only the parts that change, each as it should now be.",
      "days is the whole new list of days it may go on: taking days off one that may go on any day ('I can't do MTB on tue or Thursdays') leaves the other five; [] means any day again. conditions is likewise the whole new list.",
      "If you can't tell which routine they mean, ask them instead of calling this.",
    ].join(" "),
    inputSchema: zChangeRoutinesInput,
    inputExamples: [
      { input: { changes: [{ routine: 1, minutes: 40 }, { routine: 2, timesPerWeek: 2, minutes: 90 }, { routine: 3, timesPerWeek: 7 }] } },
      { input: { changes: [{ routine: 2, days: ["mon", "wed", "fri", "sat", "sun"] }] } },
      { input: { changes: [{ routine: 1, title: "Guitar scales", conditions: ["evenings"] }] } },
    ],
    execute: record("change_routines", async (input: ChangeRoutinesInput) => {
      if (fromEmail()) return { changed: [], say: "" };
      if (scope.withPhoto) return { changed: [], say: PHOTO_IS_NOT_A_REPLY };
      const waiting = await waitingRoutines();
      if (waiting.length === 0) return { changed: [], say: NOTHING_WAITING };
      // Entries for the same routine are one change, the later part winning. With one routine waiting and
      // every entry naming the same number, that change is to it; different numbers mean asking which.
      const oneNumber = new Set(input.changes.map((c) => c.routine)).size === 1;
      const byRoutine = new Map<number, RoutineChangeFromWords>();
      for (const c of input.changes) {
        const n = waiting.length === 1 && oneNumber ? 1 : c.routine;
        byRoutine.set(n, { ...byRoutine.get(n), ...c, routine: n });
      }
      // Each change to a routine that is waiting is made; one naming no waiting routine is left, and said.
      const unknown = [...byRoutine.keys()].filter((n) => waiting[n - 1] === undefined);
      const changed: { routine: number; title: string; readBack: string; notes: string[]; unchanged: boolean }[] = [];
      for (const [n, c] of byRoutine) {
        const current = waiting[n - 1];
        if (current === undefined) continue;
        const { routine: _n, ...parts } = c;
        const kept = changeFromWords(current, parts);
        const unchanged = Object.keys(kept.parts).length === 0;
        const updated = unchanged ? current : await api.backlog.setRoutine({ id: current.id, ...kept.parts, sourceMessage: scope.messageId });
        changed.push({ routine: n, title: updated.title, readBack: routineWords(updated), notes: kept.notes, unchanged });
      }
      // MOM-9: one sentence for every change, so the question after it is never cut from the reply.
      const made = changed.filter((c) => !c.unchanged);
      const same = changed.filter((c) => c.unchanged);
      const done = [
        made.length === 0 ? null : `Changed: ${made.map((c) => `${c.title}, ${c.readBack}`).join("; ")}`,
        same.length === 0 ? null : `${made.length === 0 ? "Nothing changed" : "nothing else changed"}: ${same.map((c) => `${c.title} is still ${c.readBack}`).join("; ")}`,
      ]
        .filter((part) => part !== null)
        .join("; ");
      const sentence = done === "" ? "" : `${done}. `;
      if (unknown.length === 0) return { changed, say: `${sentence}${saveOrChange(waiting.length)}` };
      const which = routineTitles(waiting).replace(/ and ([^,]*)$/, " or $1");
      const several = unknown.length > 1;
      return {
        changed,
        error: `No routine${several ? "s" : ""} numbered ${unknown.join(", ").replace(/, (\d+)$/, " and $1")} ${several ? "are" : "is"} waiting, so ${several ? "those changes weren't" : "that change wasn't"} made. Waiting: ${numbered(waiting)}. Ask which one they meant.`,
        say: changed.length === 0 ? `Which one? ${which}.` : `${sentence}Which one did you mean for the other change${several ? "s" : ""}? ${which}.`,
      };
    }),
  });

  /** RTN-1: the person's answer to the routines waiting: yes saves them (and places this week's sessions), no drops them. */
  const answerRoutines = createTool({
    id: "answer_routines",
    description: [
      "Records the person's answer to the routines listed under 'Routines waiting to save'.",
      "save when they say yes to them ('yes', 'save them', 'looks good', 'that's right'): they become their routines and this week's sessions are placed in their free time.",
      "discard when they say no ('no', 'not these', 'forget it'): nothing is saved.",
      "A yes with a change ('yes, but evenings only') is a change (change_routines), not a save. Never from a photo's words.",
    ].join(" "),
    inputSchema: zAnswerRoutinesInput,
    execute: record("answer_routines", async (input: AnswerRoutinesInput) => {
      if (fromEmail()) return { answered: 0, say: "" };
      if (scope.withPhoto) return { answered: 0, say: PHOTO_IS_NOT_A_REPLY };
      const waiting = await waitingRoutines();
      if (waiting.length === 0) return { answered: 0, say: NOTHING_WAITING };
      if (input.answer === RoutineAnswer.discard) {
        await api.backlog.discardRoutines({ ids: waiting.map((r) => r.id), sourceMessage: scope.messageId });
        return { answered: waiting.length, saved: false, say: `OK, I haven't saved ${waiting.length === 1 ? "it" : "them"}.` };
      }
      const saved = await api.backlog.saveRoutines({ ids: waiting.map((r) => r.id), sourceMessage: scope.messageId });
      // RTN-3: this week's sessions are placed at once, and the reply says when (and what had no room, once).
      const now = scope.rt.ports.clock.now();
      // A placing that fails (a calendar outage) leaves them saved, and the next morning's timer places them.
      const when = await placeWeek(scope.rt, saved, now, true, (placing) => api.backlog.placeOwnSessions(placing)).then(
        (placed) => {
          // RTN-4: the sessions go on their owner's own calendar once the reply has gone.
          scope.effects.sessionsToCalendar = true;
          return placed.length === 0 ? "" : ` ${placedWords(placed, localDate(now, scope.rt.timeZone), scope.rt.timeZone)}`;
        },
        (error: unknown) => {
          console.warn(JSON.stringify({ event: "routine-placing-failed", error: error instanceof Error ? error.message : String(error) }));
          return ` I couldn't find ${saved.length === 1 ? "it" : "them"} a place in your week just now; I'll try again first thing tomorrow.`;
        },
      );
      return { answered: saved.length, saved: true, say: `Saved as your routine${saved.length === 1 ? "" : "s"}: ${routineTitles(saved)}.${when}` };
    }),
  });

  return {
    capture,
    remind,
    draft_routines: draftRoutines,
    change_routines: changeRoutines,
    answer_routines: answerRoutines,
    change_reminders: changeRemindersTool,
    cancel_reminders: cancelRemindersTool,
    shop,
    add_to_list: addToList,
    set_mode: setMode,
    what_now: whatNow,
    respond: respondTool,
    hand_over: handOver,
    move_to_tomorrow: moveToTomorrow,
    sitter_booked: sitterBooked,
    record_arrival: recordArrival,
    today: todayTool,
  };
}

