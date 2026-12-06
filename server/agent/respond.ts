import { ActionKind, BacklogStatus, BlockType, Channel, DayPart, type LocalDate, LongTool, ModeKind, NotificationStatus, type PencilSlot, type Reminder, type ReminderOccurrence, ReminderStatus, RhythmSource, ShoppingStatus, zLocalTime } from "@household/contracts";
import { START_REF_PREFIX } from "../planner/first-day.ts";
import { forecasts, gatherFacts } from "../planner/gather.ts";
import { parsePencil, pencilledLine } from "../planner/pencil.ts";
import { deadlineOf, tooLate } from "../rules/deadline.ts";
import { findSlot, partOfDay, partStartHour } from "../rules/fit.ts";
import { reminderDayWords } from "../rules/remind.ts";
import { isAt, nextOccurrence, occurrenceIn } from "../rules/repeat.ts";
import { addLocalDays, atLocal, dayPartWords, localDate, localHour, longDate, weekdayOf } from "../time.ts";
import { type Effect, Effects } from "./effects.ts";
import { cancelReminder, changeReminder, closedSay, replanFor } from "./reminders.ts";
import type { JobScope } from "./scope.ts";

/** What a tap or an act did: the words, and what the job does afterwards (GT-15). */
export type Responded = { say: string; effects: Effect[] };

export function dayPartOf(hour: number): DayPart {
  return hour < 12 ? DayPart.morning : hour < 17 ? DayPart.afternoon : DayPart.evening;
}

/** What a ref is about, in words: the block title on today's plan, the backlog item, or the ref. */
export async function subjectFor(scope: JobScope, ref: string, date: LocalDate): Promise<string> {
  const api = scope.rt.system("subject");
  if (ref.startsWith("backlog:")) {
    const item = await api.backlog.get({ id: ref.slice("backlog:".length) });
    if (item !== null) return item.text;
  }
  if (ref.startsWith("reminder:")) {
    const reminder = await api.backlog.getReminder({ id: ref.slice("reminder:".length) });
    if (reminder !== null) return reminder.text;
  }
  if (ref.startsWith("shopping:")) {
    const request = await api.shopping.get({ id: ref.slice("shopping:".length) });
    if (request !== null) return request.item;
  }
  for (const d of [date, addLocalDays(date, -1)]) {
    const plan = await api.plans.latest({ date: d });
    for (const b of plan?.blocks ?? []) {
      if (!("ref" in b) || b.ref !== ref) continue;
      if (b.type === BlockType.arrival) return `${b.shop} delivery`;
      if ("title" in b) return b.title;
    }
    const pick = plan?.blocks.find((b) => b.type === BlockType.mode);
    if (pick?.type === BlockType.mode && pick.pick?.ref === ref) return pick.pick.title;
  }
  const note = (await api.jobs.notifications({ statuses: Object.values(NotificationStatus) })).find((n) => n.key === ref);
  if (note !== undefined) return note.message;
  if (ref.startsWith("washing:")) return "Hang the washing out";
  return ref;
}

async function weatherNow(scope: JobScope, now: Date): Promise<string> {
  const settings = await scope.rt.system("weather").household.settings();
  const date = localDate(now, scope.rt.timeZone);
  // HOU-170: a weather outage never fails a tap; the kept forecast stands in, or "unknown".
  const hours = (await forecasts(scope.rt, [date], settings.latitude, settings.longitude))[date] ?? [];
  const h = hours.find((x) => Number(x.hour.slice(11, 13)) === localHour(now, scope.rt.timeZone)) ?? hours[0];
  if (h === undefined) return "unknown";
  return `${h.precipitationProbability < 40 ? "dry" : "wet"} ${Math.round(h.temperatureC)}°`;
}

/** A tap's words, and what it leaves for the job to do. */
const said = (say: string, effects: Effect[] = []): Responded => ({ say, effects });

/**
 * GT-14: the occurrence a tap on a repeating reminder names (its buttons carry it), for the router to
 * close or move only that one; nothing for a one-off, or a tap that names none. Or what to say instead,
 * changing nothing: the reminder is closed, or (GT-14) the occurrence tapped is already past.
 */
function tapOn(reminder: Reminder, action: ActionKind, value: string | null, today: LocalDate): { occurrence: ReminderOccurrence } | Record<string, never> | string {
  if (reminder.status !== ReminderStatus.open) return closedSay(reminder.status);
  const tapped = reminder.cron === null || action === ActionKind.retime || action === ActionKind.cancel ? null : occurrenceIn(value);
  if (tapped === null) return {};
  if (isAt(reminder, tapped)) return { occurrence: tapped };
  return `That one has passed. The next is ${reminder.time === null ? "" : `at ${reminder.time} `}${reminderDayWords(reminder.date, today)}: ${reminder.text}.`;
}

/** CAP-10: Done on a reminder. GT-14: on a repeating one it closes this occurrence only, and the next is still to come. */
async function reminderDone(scope: JobScope, ref: string, reminder: Reminder, date: LocalDate, tap: { occurrence?: ReminderOccurrence }): Promise<Responded> {
  await scope.api.plans.respond({ ref, action: ActionKind.done, channel: scope.channel, date, value: null });
  const next = reminder.cron === null ? {} : { next: nextOccurrence(reminder.cron, reminder, scope.rt.timeZone) };
  const done = await scope.api.backlog.reminderDone({ id: reminder.id, sourceMessage: scope.messageId, ...tap, ...next });
  // Its own day's plan, and the day before's, which shows it under Tomorrow (HOU-177); a repeating one's next day's too.
  return said(`Done: ${reminder.text}.`, [Effects.closeRef(ref, "done"), Effects.replan(date), ...(await replanFor(scope, [reminder.date, done.date]))]);
}

async function respondToReminder(scope: JobScope, ref: string, action: ActionKind, date: LocalDate, value: string | null): Promise<Responded> {
  const reminder = await scope.api.backlog.getReminder({ id: ref.slice("reminder:".length) });
  if (reminder === null) return said("I can't find that reminder.");
  const tap = tapOn(reminder, action, value, date);
  if (typeof tap === "string") return said(tap);
  if (action === ActionKind.done) return reminderDone(scope, ref, reminder, date, tap);
  if (action === ActionKind.snooze || action === ActionKind.notToday) {
    const to = addLocalDays(reminder.date > date ? reminder.date : date, 1);
    await scope.api.plans.respond({ ref, action: ActionKind.snooze, channel: scope.channel, date, value: to });
    await scope.api.backlog.moveReminder({ id: reminder.id, date: to, sourceMessage: scope.messageId, ...tap });
    // Every plan that showed it or will show it: its old day, its new day and the day before each (HOU-177).
    const effects = [Effects.closeRef(ref, "dismissed"), Effects.replan(date), Effects.replan(addLocalDays(date, 1)), ...(await replanFor(scope, [reminder.date, to]))];
    return said(to === addLocalDays(date, 1) ? `Moved to tomorrow: ${reminder.text}.` : `Moved to ${longDate(to)}: ${reminder.text}.`, effects);
  }
  // HOU-174: a person's Change time or Delete on the reminder (PRV-1: they asked). Never from an email,
  // whose words are someone else's: this is the one place both actions reach, so the refusal is here.
  if (action === ActionKind.retime || action === ActionKind.cancel) {
    if (scope.channel === Channel.email) return said("");
    if (action === ActionKind.cancel) return cancelReminder(scope, reminder);
    if (value === null || !zLocalTime.safeParse(value).success) return said("What time should it be?");
    return changeReminder(scope, reminder, { date: reminder.date, time: value });
  }
  return said("Noted.");
}

/**
 * HOU-178: what to say when a pencil slot starts at or after the item's deadline ("by Friday
 * lunchtime"), with the first free slot before it if there is one; null when the slot is in time.
 */
async function tooLateToPencil(scope: JobScope, ref: string, slot: PencilSlot, now: Date): Promise<string | null> {
  const tz = scope.rt.timeZone;
  const item = await scope.api.backlog.get({ id: ref.slice("backlog:".length) });
  const deadline = item === null ? null : deadlineOf(item, tz);
  if (item === null || deadline === null || !tooLate(deadline, atLocal(slot.date, partStartHour(slot.dayPart), 0, tz))) return null;
  const today = localDate(now, tz);
  const instead = findSlot(await gatherFacts(scope.rt, today, 7), item, now, today, 7, deadline);
  const late = `That's too late: it's needed ${deadline.words}, so I haven't pencilled it in.`;
  if (instead === null) return `${late} There's no free slot for it before then.`;
  const words = dayPartWords(instead.date, today, partOfDay(instead.startHour));
  return `${late} ${words.charAt(0).toUpperCase()}${words.slice(1)} is free before then.`;
}

/**
 * HOU-173: a backlog pick's buttons are kept against the day whose plan offered it (PRO-6: one plan,
 * once), so the card closes there — on Week for a later day — as well as on Today. Anything else is today's.
 */
async function respondedOn(scope: JobScope, ref: string, action: ActionKind, hasSlot: boolean, today: LocalDate): Promise<LocalDate> {
  // HOU-179: so is Done (from the card or the Backlog's "…" menu), so an offered card closes on its own day.
  if (!ref.startsWith("backlog:") || (action !== ActionKind.accept && action !== ActionKind.done && !hasSlot)) return today;
  // HOU-179: only a card still on a screen, today's or a later day's. An offer from an earlier day is
  // no card any more, and a response kept there could fall outside the pencil window and never be read back.
  const offered = (await scope.api.plans.offers()).find((o) => `backlog:${o.itemId}` === ref)?.date;
  return offered !== undefined && offered >= today ? offered : today;
}

/**
 * Done, Not today, Snooze, hand-over, accept or answer — however it arrived (HOME-4/5, CH-8).
 * Nothing becomes overdue: a response hides the thing and is remembered, that's all.
 */
export async function respond(scope: JobScope, ref: string, action: ActionKind, value: string | null): Promise<Responded> {
  const effects: Effect[] = [];
  const answer = (say: string): Responded => ({ say, effects });
  const now = scope.rt.ports.clock.now();
  const tz = scope.rt.timeZone;
  const date = localDate(now, tz);
  const person = scope.person;
  if (person === null) return answer("I don't know who that was.");
  // HOU-148: decide about a shopping dismissal before recording anything. A second tap (or a job that
  // runs again) finds it already dismissed; a request still in play takes the ordinary "not today".
  let dismissShopping = false;
  if (ref.startsWith("shopping:") && action === ActionKind.notToday) {
    const request = await scope.api.shopping.get({ id: ref.slice("shopping:".length) });
    if (request?.status === ShoppingStatus.dismissed) return answer("That's already dismissed.");
    dismissShopping = request?.status === ShoppingStatus.failed || request?.status === ShoppingStatus.saved;
  }
  // CAP-10: Done, or Not now / Later (to tomorrow). A reminder someone asked for is theirs, not a
  // suggestion: nothing to learn from, nothing to remember.
  if (ref.startsWith("reminder:")) return respondToReminder(scope, ref, action, date, value);
  const slot = ref.startsWith("backlog:") ? parsePencil(value) : null;
  // HOU-179: Done on an item no longer on the backlog (done already, or deleted) records nothing.
  if (ref.startsWith("backlog:") && action === ActionKind.done) {
    const item = await scope.api.backlog.get({ id: ref.slice("backlog:".length) });
    if (item === null || item.status === BacklogStatus.done) return answer("That's already off the list.");
  }
  // HOU-178: a slot at or after the deadline in the item's own words is never pencilled in. Nothing is
  // recorded and the item is left as it is (PRV-1).
  if (action === ActionKind.accept && slot !== null) {
    const late = await tooLateToPencil(scope, ref, slot, now);
    if (late !== null) return answer(late);
  }
  const on = await respondedOn(scope, ref, action, slot !== null, date);
  await scope.api.plans.respond({ ref, action, channel: scope.channel, date: on, value });
  const subject = await subjectFor(scope, ref, date);

  // HOU-149: "Getting started" cards are about the app, not the house's life: nothing to learn or
  // remember. HOU-157: nor is an "Added to the shop" card.
  if (ref.startsWith("shopping:") && ref.endsWith(":added") && action === ActionKind.notToday) {
    effects.push(Effects.closeRef(ref, "dismissed"));
    return answer("Okay, dismissed.");
  }
  if (ref.startsWith(START_REF_PREFIX)) {
    effects.push(Effects.closeRef(ref, "dismissed"));
    return answer("Okay, not now.");
  }
  const learnable: readonly ActionKind[] = [ActionKind.accept, ActionKind.notToday, ActionKind.snooze, ActionKind.handOver, ActionKind.done];
  if (learnable.includes(action)) {
    const mode = await scope.rt.system("mode").household.activeMode();
    const hour = localHour(now, tz);
    await scope.api.learning.record({
      kind: action === ActionKind.notToday ? ActionKind.notToday : action === ActionKind.accept ? ActionKind.accept : action === ActionKind.snooze ? ActionKind.snooze : action === ActionKind.handOver ? ActionKind.handOver : ActionKind.done,
      subject,
      ref,
      person,
      date,
      dayPart: dayPartOf(hour),
      weekday: weekdayOf(date),
      hour,
      weather: await weatherNow(scope, now),
      dayMode: mode?.mode ?? ModeKind.normal,
      at: now.toISOString(),
    });
  }
  effects.push(Effects.closeRef(ref, action === ActionKind.done ? "done" : "dismissed"));

  if (ref.startsWith("backlog:")) {
    const id = ref.slice("backlog:".length);
    if (action === ActionKind.notToday) {
      const item = await scope.api.backlog.notNow({ id });
      effects.push(Effects.remember(`Said not now to "${subject}" on a ${weekdayOf(date)} ${dayPartOf(localHour(now, tz))}.`));
      return answer(item.status === "parked" ? `Okay. That's three times, so "${subject}" is parked until you bring it back.` : "Okay, not now.");
    }
    if (action === ActionKind.done) {
      // PRV-1: the person's own tap, so the router allows it only from this message (HOU-179).
      await scope.api.backlog.markDone({ id, sourceMessage: scope.messageId });
      // HOU-179: today's screens, and the day it was offered for, are planned again without it.
      effects.push(...(await replanFor(scope, [date, on])));
      return answer(`Nice. "${subject}" is off the list.`);
    }
    // HOU-173: kept as the response (PRV-1: nothing is written to the calendar); Today, Week and the
    // Backlog read it back as "Pencilled in for Wednesday morning".
    if (action === ActionKind.accept) return answer(slot === null ? `Pencilled in: ${subject}.` : `${pencilledLine(slot, date)}: ${subject}.`);
  }
  if (ref.startsWith("question:") && action === ActionKind.answer && value !== null) {
    const q = await scope.api.learning.answer({ id: ref.slice("question:".length), answer: value });
    const days = Number(value);
    if (q.topic === "chore-rhythm" && Number.isFinite(days) && days > 0) await scope.api.learning.upsertRhythm({ subject: q.subject, everyDays: days, usualWeekday: null, source: RhythmSource.answered });
    return answer("Thanks, noted.");
  }
  if (ref.startsWith("wellbeing:") && action === ActionKind.notHelpful) {
    effects.push(Effects.remember("Said wellbeing suggestions were not helpful."));
    return answer("Understood. I'll keep those to myself for a month.");
  }
  // HOU-148: a shopping request that went nowhere, dismissed with one tap; today is replanned so it
  // leaves the home screen too (HOME-4, PRO-9).
  if (dismissShopping) {
    await scope.api.shopping.dismiss({ id: ref.slice("shopping:".length) });
    effects.push(Effects.replan(date));
    return answer("Okay, dismissed.");
  }
  if (ref.startsWith("shopping:") && action === ActionKind.answer && value !== null) {
    effects.push(Effects.long({ tool: LongTool.shop, requestId: ref.slice("shopping:".length), sku: value }));
    return answer("Adding that one.");
  }
  if (ref.startsWith("sitter:") && action === ActionKind.accept && value !== null) {
    effects.push(Effects.sitterAsk(value, ref.slice("sitter:".length), person));
    return answer(`I've asked ${value}.`);
  }
  if (action === ActionKind.snooze) return answer("Moved to tomorrow.");
  if (action === ActionKind.notToday) {
    effects.push(Effects.remember(`Dismissed "${subject}" on a ${weekdayOf(date)} ${dayPartOf(localHour(now, tz))}.`));
    return answer("Okay, not today.");
  }
  if (action === ActionKind.done) return answer("Done.");
  return answer("Noted.");
}
