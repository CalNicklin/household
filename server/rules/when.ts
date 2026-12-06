import { Cron } from "croner";
import { type LocalDate, Meridiem, PartOfDay, ReminderDay, Weekday, type When } from "@household/contracts";
import { addLocalDays, localDate, localTime, longDate, weekdayOf } from "../time.ts";

/**
 * GT-3: the one time resolver. A `When` the model read from someone's words, the time now and the house's
 * time zone become a day, a time or a window, and the days it covers, with what was assumed. Rules only:
 * it never reads words.
 */

const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (h: number, m: number) => `${pad(h)}:${pad(m)}`;

/** CAP-10: what each part of the day means as a time, when no clock time was said. */
const PART_OF_DAY_TIME: Readonly<Record<PartOfDay, string>> = {
  [PartOfDay.morning]: "09:00",
  [PartOfDay.midday]: "12:00",
  [PartOfDay.afternoon]: "14:00",
  [PartOfDay.evening]: "19:00",
  [PartOfDay.tonight]: "20:00",
};
export const partOfDayTime = (part: PartOfDay) => PART_OF_DAY_TIME[part];

/** GT-3: how far ahead a cron is looked at for its next time; one with none in a year never happens. */
const CRON_HORIZON_DAYS = 366;

/**
 * CAP-10: a clock time as said (an hour, minutes, and am or pm if said) as a time of day. An hour with
 * no am or pm is read as people say it: "tonight at 8" and "at 3" are afternoon or evening, "morning at
 * 8" is morning, and otherwise the next 7 to 12 o'clock still to come today (in the morning on a later day).
 * null for a time that can't be (13 o'clock pm).
 */
export function clockTime(said: { hour: number; minute?: number | undefined; meridiem?: Meridiem | undefined }, evening: boolean, morning: boolean, nowTime: string | null): string | null {
  const hour = said.hour;
  const minute = said.minute ?? 0;
  if (said.meridiem !== undefined) {
    if (hour < 1 || hour > 12) return null;
    return hhmm((hour % 12) + (said.meridiem === Meridiem.pm ? 12 : 0), minute);
  }
  if (hour >= 13 || hour === 0) return hhmm(hour, minute);
  if (evening) return hhmm(hour === 12 ? 12 : hour + 12, minute);
  if (morning) return hhmm(hour, minute);
  if (hour <= 6) return hhmm(hour + 12, minute);
  if (nowTime === null || hour === 12) return hhmm(hour, minute);
  const am = hhmm(hour, minute);
  return am > nowTime ? am : hhmm(hour + 12, minute);
}

type Day = NonNullable<When["on"]>;
export const isWeekday = (day: Day | undefined): day is Weekday => day !== undefined && (Object.values(Weekday) as string[]).includes(day);

/** PRO-2: the day a `Day` means from `from`: today, tomorrow, the next such weekday (that day included), or the date itself. */
export function dayOf(day: Day | undefined, today: LocalDate, from: LocalDate = today): LocalDate {
  if (day === undefined || day === ReminderDay.today) return from;
  if (day === ReminderDay.tomorrow) return addLocalDays(today, 1);
  if (!isWeekday(day)) return day;
  for (let n = 0; n < 7; n++) {
    const d = addLocalDays(from, n);
    if (weekdayOf(d) === day) return d;
  }
  return from;
}

/** GT-3: why a `When` gives no time: what the handler tells the person, in its own words. */
export const WhenProblem = {
  /** A clock time that can't be (13 o'clock pm). */
  badClock: "bad-clock",
  /** The time or day has already gone. */
  gone: "gone",
  /** The last day is before the first. */
  backwards: "backwards",
  /** A cron that never comes round. */
  never: "never",
  /** Fields that can't go together (a cron with a day). */
  mixed: "mixed",
} as const;
export type WhenProblem = (typeof WhenProblem)[keyof typeof WhenProblem];

export type Resolved = {
  /** The first or only day. */
  date: LocalDate;
  /** The time on that day, or null for any time that day. */
  time: string | null;
  /** The last day it covers (`date` for one day). */
  last: LocalDate;
  window: { from: string; to: string } | null;
  /** The days of the week it may go on; empty for any. */
  days: Weekday[];
  /** A repeating time, standard five-field cron, in the house's time zone. */
  cron: string | null;
  /** What the house filled in that wasn't said, in words ("09:00 for the morning"). */
  assumed: string[];
};
export type Resolution = { ok: true; when: Resolved } | { ok: false; problem: WhenProblem; error: string; time: string | null; date: LocalDate };

const fail = (problem: WhenProblem, error: string, date: LocalDate, time: string | null = null): Resolution => ({ ok: false, problem, error, date, time });

/** GT-3 / GT-14: the next times a cron comes round after `after`, in the house's time zone; a time a clock change skips moves on, one it repeats counts once. */
export function cronTimes(cron: string, after: Date, timeZone: string, count: number): Date[] {
  const job = new Cron(cron, { timezone: timeZone, paused: true });
  const out: Date[] = [];
  let from = after;
  const horizon = after.getTime() + CRON_HORIZON_DAYS * 86_400_000;
  while (out.length < count) {
    const next = job.nextRun(from);
    if (next === null || next.getTime() > horizon) break;
    out.push(next);
    from = next;
  }
  return out;
}

/** GT-3: the cron's times that fall between `from` and `to` (inclusive), for a screen or the reminders timer. */
export function cronTimesBetween(cron: string, from: Date, to: Date, timeZone: string): Date[] {
  const job = new Cron(cron, { timezone: timeZone, paused: true });
  const out: Date[] = [];
  let at = new Date(from.getTime() - 1);
  for (;;) {
    const next = job.nextRun(at);
    if (next === null || next > to) return out;
    out.push(next);
    at = next;
  }
}

function resolveCron(when: When & { cron: string }, now: Date, timeZone: string): Resolution {
  const today = localDate(now, timeZone);
  if (when.on !== undefined || when.at !== undefined || when.part !== undefined || when.inMinutes !== undefined || when.window !== undefined)
    return fail(WhenProblem.mixed, "A cron already says when: send cron alone (with until for when it stops), or leave cron out for a one-off.", today);
  const [next] = cronTimes(when.cron, now, timeZone, 1);
  if (next === undefined) return fail(WhenProblem.never, `"${when.cron}" never comes round: send a cron with a day that exists.`, today);
  const date = localDate(next, timeZone);
  const last = when.until === undefined ? date : dayOf(when.until, today, date);
  if (last < date) return fail(WhenProblem.backwards, `It would stop (${longDate(last)}) before it first comes round (${longDate(date)}): send a later until.`, date);
  return { ok: true, when: { date, time: localTime(next, timeZone), last: when.until === undefined ? date : last, window: null, days: [], cron: when.cron, assumed: [] } };
}

/**
 * GT-3: when, from what the model read. Nothing, or just today, is later today with no time; a day is
 * that day; a clock time or a part of the day gives a time too (an hour with no am or pm is the next
 * one still to come, a part of the day is its usual time); "in an hour" is an hour from now. Today's
 * weekday with a time already gone is next week's. A part of the day already over today ("tonight" at
 * ten past nine) is later today with no time. `onDate` is the day used when none was said (a thing's
 * own day, when it is re-timed). A day or time already gone is a problem for the handler to word.
 */
export function resolveWhen(when: When, now: Date, timeZone: string, onDate?: LocalDate): Resolution {
  if (when.cron !== undefined) return resolveCron({ ...when, cron: when.cron }, now, timeZone);
  const today = localDate(now, timeZone);
  const nowTime = localTime(now, timeZone);
  const span = (date: LocalDate, time: string | null, assumed: string[] = []): Resolution => {
    const last = when.until === undefined ? date : dayOf(when.until, today, date);
    if (last < date) return fail(WhenProblem.backwards, `The last day (${longDate(last)}) is before the first (${longDate(date)}).`, date, time);
    return { ok: true, when: { date, time, last, window: when.window ?? null, days: when.days ?? [], cron: null, assumed } };
  };
  if (when.inMinutes !== undefined) {
    const at = new Date(now.getTime() + when.inMinutes * 60_000);
    return span(localDate(at, timeZone), localTime(at, timeZone));
  }
  const date = when.on === undefined ? (onDate ?? today) : dayOf(when.on, today);
  // Today's weekday with a time ("Monday at 9am", "Monday morning" said on Monday afternoon): today if that
  // time is still to come, read as any time today is; once it has gone, next week's.
  if (date === today && isWeekday(when.on) && (when.at !== undefined || when.part !== undefined)) {
    const todays = resolveWhen({ ...when, on: ReminderDay.today }, now, timeZone);
    if (todays.ok ? todays.when.time !== null && todays.when.time > nowTime : todays.problem !== WhenProblem.gone) return todays;
    const { on: _on, ...rest } = when;
    return resolveWhen(rest, now, timeZone, addLocalDays(today, 7));
  }
  if (date < today) return fail(WhenProblem.gone, `${longDate(date)} has already gone.`, date);
  const evening = when.part === PartOfDay.evening || when.part === PartOfDay.tonight || when.part === PartOfDay.afternoon;
  const morning = when.part === PartOfDay.morning;
  if (when.at !== undefined) {
    const time = clockTime(when.at, evening, morning, date === today ? nowTime : null);
    if (time === null) return fail(WhenProblem.badClock, "That clock time can't be: an hour from 1 to 12 with am or pm, or 0 to 23 without.", date);
    if (date === today && time <= nowTime) return fail(WhenProblem.gone, `${time} has already gone today.`, date, time);
    const guessed = when.at.meridiem === undefined && when.at.hour >= 1 && when.at.hour <= 12 ? [`${time} for ${when.at.hour}${when.at.minute === undefined ? "" : `:${pad(when.at.minute)}`}`] : [];
    return span(date, time, guessed);
  }
  if (when.part === undefined) return span(date, null);
  const time = PART_OF_DAY_TIME[when.part];
  return date === today && time <= nowTime ? span(date, null) : span(date, time, [`${time} for the ${when.part}`]);
}

/**
 * HOU-174 / GT-3: a thing's new day and time, from a change the model read: a day with no time keeps its
 * time; a time with no day keeps its day; `noTime` takes the time off. Today's weekday after the thing's
 * time is next week's. null when the change says nothing about when.
 */
export function retime(when: When, current: { date: LocalDate; time: string | null }, now: Date, timeZone: string): Resolution | null {
  const today = localDate(now, timeZone);
  if (when.noTime === true) return { ok: true, when: { date: when.on === undefined ? current.date : dayOf(when.on, today), time: null, last: current.date, window: null, days: [], cron: null, assumed: [] } };
  if (when.at !== undefined || when.part !== undefined || when.inMinutes !== undefined || when.cron !== undefined) return resolveWhen(when, now, timeZone, current.date);
  if (when.on === undefined) return null;
  const date = dayOf(when.on, today);
  // "Move it to Monday" on Monday after its time: next Monday's, as for a thing set.
  const gone = date === today && isWeekday(when.on) && current.time !== null && current.time <= localTime(now, timeZone);
  const day = gone ? addLocalDays(today, 7) : date;
  return { ok: true, when: { date: day, time: current.time, last: day, window: null, days: [], cron: null, assumed: [] } };
}
