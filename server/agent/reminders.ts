import { Limits, type LocalDate, type Reminder, ReminderStatus } from "@household/contracts";
import { CLOSED_WORD, reminderDayWords, type ReminderWhen } from "../rules/remind.ts";
import { addLocalDays, localDate, localTime, longDate } from "../time.ts";
import { type Effect, Effects } from "./effects.ts";
import type { JobScope } from "./scope.ts";

/**
 * HOU-174: moving, re-timing or cancelling a reminder, only ever because a person asked: they said so
 * to the house, or tapped Change time or Delete on it (PRV-1). Never on the app's own initiative.
 */

const dayWords = reminderDayWords;

/** "09:00 Wednesday 4 November: Check BoyBoy's nap", for asking which one. */
const reminderLine = (r: Reminder, today: LocalDate) => `${r.time === null ? "" : `${r.time} `}${dayWords(r.date, today)}: ${r.text}`;

const CLOSED: Record<Exclude<ReminderStatus, "open">, string> = {
  [ReminderStatus.done]: "That's already done.",
  [ReminderStatus.moved]: "That's on the Backlog now.",
  [ReminderStatus.cancelled]: "That reminder was cancelled.",
};

/** What to say about a reminder that is no longer open (done, on the Backlog or cancelled). */
export const closedSay = (status: ReminderStatus): string => (status === ReminderStatus.open ? "" : CLOSED[status]);

type Closed = Reminder & { status: Exclude<ReminderStatus, "open"> };
export const isClosed = (r: Reminder): r is Closed => r.status !== ReminderStatus.open;

/**
 * What became of reminders that are no longer open, short enough to be said whole. Alone, it says that
 * nothing was changed; `besides` (others in the same ask were worked on) makes it one sentence to follow
 * theirs, never saying nothing changed when something did.
 */
export function goneSay(rs: readonly Closed[], today: LocalDate, besides = false): string {
  const [one] = rs;
  if (besides) return `Already ${rs.length === 1 && one !== undefined ? `${CLOSED_WORD[one.status]}, so not changed: ${reminderLine(one, today)}` : `off, so not changed: ${rs.map((r) => `${reminderLine(r, today)} (${CLOSED_WORD[r.status]})`).join("; ")}`}.`;
  if (rs.length === 1 && one !== undefined) return `${reminderLine(one, today)}. ${closedSay(one.status)} Nothing was changed.`;
  return `None of those is still on: ${rs.map((r) => `${reminderLine(r, today)} (${CLOSED_WORD[r.status]})`).join("; ")}. Nothing was changed.`;
}

/** What can read reminders: an actor's API (a tool) or the system's (the job, building the prompt). */
type ReminderReader = {
  upcomingReminders(input: { from: LocalDate; closed?: boolean }): Promise<Reminder[]>;
  getReminder(input: { id: string }): Promise<Reminder | null>;
};

/** Soonest first: by day, then time (no time last), then when it was asked for. */
const order = (r: Reminder) => `${r.date} ${r.time ?? "99:99"} ${r.createdAt} ${r.id}`;

/**
 * HOU-174: the reminders a change or cancel can name, in the order the prompt numbers them: from today
 * on, open and closed (HOU-177: so the house can say one is already done or cancelled, never offer
 * another in its place), soonest first, at most `remindersListed`, always with the one this message is
 * about. The prompt and the tools both build it here, so a number means the same reminder to both.
 */
export async function remindersInView(backlog: ReminderReader, today: LocalDate, about: string | null): Promise<Reminder[]> {
  const all = [...(await backlog.upcomingReminders({ from: today })), ...(await backlog.upcomingReminders({ from: today, closed: true }))];
  // limit: remindersListed
  const listed = all.toSorted((a, b) => order(a).localeCompare(order(b))).slice(0, Limits.remindersListed.value);
  if (about?.startsWith("reminder:") !== true || listed.some((r) => `reminder:${r.id}` === about)) return listed;
  const seen = await backlog.getReminder({ id: about.slice("reminder:".length) });
  // limit: remindersListed
  return seen === null ? listed : [...listed.slice(0, Limits.remindersListed.value - 1), seen];
}

/** "07:30 Wednesday 4 November: Check BoyBoy's lunchtime nap; …": the open ones, for asking which. */
export const openListWords = (listed: readonly Reminder[], today: LocalDate) =>
  listed
    .filter((r) => !isClosed(r))
    .map((r) => reminderLine(r, today))
    .join("; ");

/** Today and tomorrow's screens, and any other day already planned, that showed or will show it: the re-plans. */
export async function replanFor(scope: Pick<JobScope, "rt" | "api">, dates: readonly LocalDate[]): Promise<Effect[]> {
  const today = localDate(scope.rt.ports.clock.now(), scope.rt.timeZone);
  const shownOn = new Set(dates.flatMap((d) => [d, addLocalDays(d, -1)]).filter((d) => d >= today));
  const out: Effect[] = [];
  for (const d of [...shownOn].sort()) {
    const planned = d <= addLocalDays(today, 1) || (await scope.api.plans.latest({ date: d })) !== null;
    if (planned) out.push(Effects.replan(d));
  }
  return out;
}

/** A new day and time for a reminder the person asked to change. */
export async function changeReminder(scope: JobScope, reminder: Reminder, when: ReminderWhen): Promise<{ changed: boolean; say: string; effects: Effect[] }> {
  const now = scope.rt.ports.clock.now();
  const today = localDate(now, scope.rt.timeZone);
  if (when.date < today) return { changed: false, say: `${longDate(when.date)} has already gone. Say a later day.`, effects: [] };
  if (when.date === today && when.time !== null && when.time <= localTime(now, scope.rt.timeZone)) return { changed: false, say: `${when.time} has already gone today. Say a later time.`, effects: [] };
  if (when.date === reminder.date && when.time === reminder.time) return { changed: false, say: `It's already ${when.time === null ? "" : `at ${when.time} `}${dayWords(when.date, today)}: ${reminder.text}.`, effects: [] };
  const changed = await scope.api.backlog.changeReminder({ id: reminder.id, date: when.date, time: when.time, sourceMessage: scope.messageId });
  // Done, moved to the Backlog or cancelled in the meantime: the router left it as it was.
  if (changed.status !== ReminderStatus.open) return { changed: false, say: closedSay(changed.status), effects: [] };
  return { changed: true, say: `Moved: ${changed.text}, now ${changed.time === null ? "" : `at ${changed.time} `}${dayWords(changed.date, today)}.`, effects: await replanFor(scope, [reminder.date, changed.date]) };
}

/** Cancel a reminder the person asked to cancel. */
export async function cancelReminder(scope: JobScope, reminder: Reminder): Promise<{ cancelled: boolean; say: string; effects: Effect[] }> {
  const today = localDate(scope.rt.ports.clock.now(), scope.rt.timeZone);
  const cancelled = await scope.api.backlog.cancelReminder({ id: reminder.id, sourceMessage: scope.messageId });
  if (cancelled.status !== ReminderStatus.cancelled) return { cancelled: false, say: closedSay(cancelled.status), effects: [] };
  return { cancelled: true, say: `Cancelled the ${reminder.time === null ? "" : `${reminder.time} `}reminder ${dayWords(reminder.date, today)}: ${reminder.text}.`, effects: await replanFor(scope, [reminder.date]) };
}
