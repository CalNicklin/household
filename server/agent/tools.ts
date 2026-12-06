import { createTool } from "@mastra/core/tools";
import { ActionKind, type BacklogTag, Channel, Limits, ListWriteOutcome, LongTool, type ModeKind as Mode, ModeKind, ModeLabel, Urgency, zActionKind, zBacklogTag } from "@household/contracts";
import { z } from "zod";
import { gatherFacts, oneThingCandidates } from "../planner/gather.ts";
import { placedWords, placeWeek } from "../planner/sessions.ts";
import { inQuietHours } from "../rules/budget.ts";
import { adultsOf, contextLine, eventsOn } from "../rules/day.ts";
import { parseOrder } from "../rules/orders.ts";
import { reminderFor, reminderWhen, retimeWhen } from "../rules/remind.ts";
import { readChange, readRoutine, routinesWords, routineTitles, routineWords, waitingSince, whichRoutine } from "../rules/routine.ts";
import { guessTags } from "../rules/tags.ts";
import { dayIn, daysIn } from "../rules/when.ts";
import { addLocalDays, atLocal, clock, localDate, localTime, longDate, startOfLocalDay } from "../time.ts";
import { cancelReminder, changeReminder, findReminder } from "./reminders.ts";
import { respond, subjectFor } from "./respond.ts";
import type { JobScope } from "./scope.ts";

// limit: defaultQuietStartHour
// limit: defaultQuietEndHour
const personDefaults = { quietStartHour: Limits.defaultQuietStartHour.value, quietEndHour: Limits.defaultQuietEndHour.value };

const NOTHING_PRESSING = { title: "Nothing pressing today", why: "No rule, calendar entry or quick backlog job needs doing now." } as const;

/**
 * HOU-177 (PRV-1): Done and Not now on a reminder are only ever a person's tap. By message, a reminder
 * changes only through change_reminder or cancel_reminder, which find the one the person named.
 */
export const TAP_A_REMINDER = "Nothing was changed: a reminder is done or put off by tapping it. Ask to change its time or cancel it instead.";

/** RTN-1: the question that follows what the house understood, or a change to it. */
const saveOrChange = (n: number) => `Shall I save ${n === 1 ? "it" : "them"}, or is there anything to change?`;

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
   * CAP-10: a reminder someone asks for. The time and the people are read by rules (server/rules/remind.ts),
   * never guessed by the model; it shows on Today, and messages the people named when it is due.
   */
  let reminders = 0;
  const remind = createTool({
    id: "remind",
    description:
      "A reminder someone asks for: 'remind me to…', 'remind us to… tonight', 'remind Tom to… at 8', 'don't let me forget to… tomorrow', 'remind us later'. `text` is the thing to do, in their words without 'remind me to'. `for` is who, as they said it: 'me', 'us', or names. `when` is the time as they said it ('tonight', 'at 8', 'tomorrow morning', 'later'), or leave it out. Never capture a reminder.",
    inputSchema: z.object({ text: z.string().min(1), for: z.array(z.string()).optional(), when: z.string().nullable().optional() }),
    execute: record("remind", async (input: { text: string; for?: string[] | undefined; when?: string | null | undefined }) => {
      const index = reminders++;
      const now = rt.ports.clock.now();
      const date = today();
      const people = await rt.system("remind").household.people();
      const who = reminderFor(input.for ?? ["me"], scope.person, people);
      const others = adultsOf(people).map((p) => p.name);
      if (who.unknown.length > 0 || who.ids.length === 0) return { set: false, say: `Who should I remind? I can remind ${others.join(", ").replace(/, ([^,]*)$/, " or $1")}, or "us" for everyone.` };
      const when = reminderWhen(input.when ?? null, now, tz);
      if (when === null) return { set: false, say: `Which day do you mean? I couldn't tell from "${input.when ?? ""}".` };
      if (when.date < date || (when.date === date && when.time !== null && when.time <= localTime(now, tz)))
        return { set: false, say: `${when.time ?? "That"} has already gone today. Say a later time, or tomorrow.` };
      const reminder = await api.backlog.remind({ text: input.text, for: who.ids, date: when.date, time: when.time, createdVia: scope.channel, sourceMessage: scope.messageId, index });
      for (const d of [date, addLocalDays(date, 1)]) if (d <= reminder.date && !scope.effects.replan.includes(d)) scope.effects.replan.push(d);
      const names = reminder.for.map((id) => (id === scope.person ? "you" : (people.find((p) => p.id === id)?.name ?? id)));
      const whom = names.length <= 1 ? (names[0] ?? "you") : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
      const day = reminder.date === date ? "today" : reminder.date === addLocalDays(date, 1) ? "tomorrow" : longDate(reminder.date);
      if (reminder.time === null) return { set: true, id: reminder.id, say: `I'll remind ${whom}: ${reminder.text}. ${day === "today" ? "It's on Today for the rest of the day." : `It'll be on the home screen ${day}.`}` };
      return { set: true, id: reminder.id, say: `I'll remind ${whom} at ${reminder.time} ${day}: ${reminder.text}.` };
    }),
  });

  /**
   * HOU-174: move, re-time or cancel a reminder, only when a person asks to (PRV-1). Which one is read
   * by rules from what they said; several that could match means asking, never guessing.
   */
  const whichReminder = z
    .string()
    .describe("Which reminder, in their words: 'the BoyBoy reminder', 'the 9 o'clock one', 'Wednesday's reminder', 'that one'.");
  const aboutRef = z.string().nullable().optional().describe("The About ref, when they mean the thing they are looking at ('this', 'that one').");
  // PRV-1: an email carries words someone else wrote (an order, a forward), never the person's own ask,
  // so no email changes or cancels a reminder.
  const fromEmail = () => scope.channel === Channel.email;
  const changeReminderTool = createTool({
    id: "change_reminder",
    description:
      "Only when someone explicitly asks to move, re-time or change an existing reminder: 'make the BoyBoy reminder 7:30', 'move that reminder to Thursday', 'make it earlier, 730'. `when` is the new time or day as they said it. Never on your own initiative, and never set a second reminder instead.",
    inputSchema: z.object({ which: whichReminder, ref: aboutRef, when: z.string().min(1) }),
    execute: record("change_reminder", async (input: { which: string; ref?: string | null | undefined; when: string }) => {
      if (fromEmail()) return { changed: false, say: "" };
      const found = await findReminder(scope, input.which, input.ref);
      if ("say" in found) return { changed: false, say: found.say };
      const when = retimeWhen(input.when, found.reminder, rt.ports.clock.now(), tz);
      if (when === null) return { changed: false, say: `What time should it be? I couldn't tell from "${input.when}".` };
      return changeReminder(scope, found.reminder, when);
    }),
  });
  const cancelReminderTool = createTool({
    id: "cancel_reminder",
    description: "Only when someone explicitly asks to cancel, delete or stop an existing reminder: 'cancel the 9 o'clock BoyBoy reminder', 'delete that reminder', 'I don't need the dentist reminder'. Never on your own initiative.",
    inputSchema: z.object({ which: whichReminder, ref: aboutRef }),
    execute: record("cancel_reminder", async (input: { which: string; ref?: string | null | undefined }) => {
      if (fromEmail()) return { cancelled: false, say: "" };
      const found = await findReminder(scope, input.which, input.ref);
      if ("say" in found) return { cancelled: false, say: found.say };
      return cancelReminder(scope, found.reminder);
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
    description: "Done, not today, snooze or accept on something on the screen, by its ref. Never on a reminder: use change_reminder or cancel_reminder when someone asks.",
    // HOU-174: a reminder's Change time and Delete are a person's tap, or change_reminder / cancel_reminder; never this.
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
   * RTN-1: things someone wants to do regularly for themselves. The model passes each one's words as
   * said or written; rules read how often, how long and when (server/rules/routine.ts). They are kept as
   * drafts and read back in the chat; nothing is saved until the person says yes (save_routines).
   */
  const scheduleRoutines = createTool({
    id: "schedule_routines",
    description:
      "Something someone wants to do regularly for themselves (guitar practice, a training plan, a bike ride), asked to be scheduled or done weekly, from their words or a photo of a written list or plan. `routines` has one entry per routine, in their words or as written, with whatever they said about how often, how long and when ('guitar practice, three times a week, about 30 minutes'). Never work out the numbers yourself; never capture or remind instead.",
    // limit: routinesPerMessage
    inputSchema: z.object({ routines: z.array(z.string().min(1)).min(1).max(Limits.routinesPerMessage.value) }),
    execute: record("schedule_routines", async (input: { routines: string[] }) => {
      // PRV-1: an email carries someone else's words, never a person's own ask.
      if (scope.person === null || fromEmail()) return { drafted: 0, ids: [], say: "" };
      const parts = input.routines.map(readRoutine).filter((r) => r !== null);
      if (parts.length === 0) return { drafted: 0, ids: [], say: 'I couldn\'t tell what to schedule. Say what it is and how often, like "guitar, three times a week".' };
      const drafts = await api.backlog.draftRoutines({ routines: parts, createdVia: scope.channel, sourceMessage: scope.messageId });
      return { drafted: drafts.length, ids: drafts.map((d) => d.id), say: `Here's what I understood: ${routinesWords(drafts)}. ${saveOrChange(drafts.length)}` };
    }),
  });

  /** RTN-1: a change to a routine waiting to be saved, said in the chat. Rules read which one and what changes. */
  const changeRoutine = createTool({
    id: "change_routine",
    description:
      "Only while 'Routines waiting to save' is shown, when they change something about one of them: 'make guitar four times a week', '45 minutes', 'evenings only', 'not at weekends', 'I can't do it on Tuesdays', 'call it scales'. One call for each routine they change: a message changing three routines is three calls. `change` is their words about that one routine, as they said them; `which` is the routine's name as it is listed, if they named it (even misheard, e.g. 'Mum' for 'MTB'). Never work out the change yourself.",
    inputSchema: z.object({ change: z.string().min(1), which: z.string().nullable().optional() }),
    execute: record("change_routine", async (input: { change: string; which?: string | null | undefined }) => {
      if (fromEmail()) return { changed: false, say: "" };
      if (scope.withPhoto) return { changed: false, say: PHOTO_IS_NOT_A_REPLY };
      const waiting = await waitingRoutines();
      if (waiting.length === 0) return { changed: false, say: NOTHING_WAITING };
      const routine = whichRoutine(`${input.which ?? ""} ${input.change}`, waiting);
      if (routine === null) return { changed: false, say: `Which one? ${routineTitles(waiting).replace(/ and ([^,]*)$/, " or $1")}.` };
      const change = readChange(input.change, routine);
      if (change === null) return { changed: false, say: 'I couldn\'t tell what to change. Say something like "four times a week", "45 minutes" or "evenings only".' };
      const updated = await api.backlog.setRoutine({ id: routine.id, ...change, sourceMessage: scope.messageId });
      return { changed: true, id: updated.id, say: `Changed: ${updated.title}, ${routineWords(updated)}. ${saveOrChange(waiting.length)}` };
    }),
  });

  /** RTN-1: "yes": the routines waiting to be saved become this person's routines. */
  const saveRoutinesTool = createTool({
    id: "save_routines",
    description: "Only while 'Routines waiting to save' is shown, when they say yes to them: 'yes', 'save them', 'looks good', 'that's right'.",
    inputSchema: z.object({}),
    execute: record("save_routines", async () => {
      if (fromEmail()) return { saved: 0, say: "" };
      if (scope.withPhoto) return { saved: 0, say: PHOTO_IS_NOT_A_REPLY };
      const waiting = await waitingRoutines();
      if (waiting.length === 0) return { saved: 0, say: NOTHING_WAITING };
      const saved = await api.backlog.saveRoutines({ ids: waiting.map((r) => r.id), sourceMessage: scope.messageId });
      // RTN-3: this week's sessions are placed at once, and the reply says when (and what had no room, once).
      const now = scope.rt.ports.clock.now();
      // A placing that fails (a calendar outage) leaves them saved, and the next morning's timer places them.
      const when = await placeWeek(scope.rt, saved, now, true, (input) => api.backlog.placeOwnSessions(input)).then(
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
      return { saved: saved.length, ids: saved.map((r) => r.id), say: `Saved as your routine${saved.length === 1 ? "" : "s"}: ${routineTitles(saved)}.${when}` };
    }),
  });

  /** RTN-1: "no": the routines waiting to be saved are turned down, and nothing is saved. */
  const discardRoutinesTool = createTool({
    id: "discard_routines",
    description: "Only while 'Routines waiting to save' is shown, when they say no to them: 'no', 'not these', 'forget it', 'don't save them'.",
    inputSchema: z.object({}),
    execute: record("discard_routines", async () => {
      if (fromEmail()) return { discarded: 0, say: "" };
      if (scope.withPhoto) return { discarded: 0, say: PHOTO_IS_NOT_A_REPLY };
      const waiting = await waitingRoutines();
      if (waiting.length === 0) return { discarded: 0, say: NOTHING_WAITING };
      await api.backlog.discardRoutines({ ids: waiting.map((r) => r.id), sourceMessage: scope.messageId });
      return { discarded: waiting.length, say: `OK, I haven't saved ${waiting.length === 1 ? "it" : "them"}.` };
    }),
  });

  return {
    capture,
    remind,
    schedule_routines: scheduleRoutines,
    change_routine: changeRoutine,
    save_routines: saveRoutinesTool,
    discard_routines: discardRoutinesTool,
    change_reminder: changeReminderTool,
    cancel_reminder: cancelReminderTool,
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

