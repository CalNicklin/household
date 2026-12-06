/**
 * RTN-3: where a routine's sessions may go in a week. Plain rules (PRO-8): a gap is allowed only in its
 * owner's own free time, never on top of something in their calendar, never on a slow, sick or away
 * day, never in their quiet hours, and only on its days and where the routine's conditions hold. Which allowed gaps
 * are used is a rule too: the week's sessions spread over different days.
 */
import { type LocalDate, type PersonSettings, type Routine, RoutineCondition, Weekday, WeekdayOrder } from "@household/contracts";
import { addLocalDays, atLocal, clock, daysBetween, localDate, localHour, shortWeekday, weekdayOf } from "../time.ts";
import { inQuietHours } from "./budget.ts";
import { DAY_END_HOUR, DAY_START_HOUR, type HouseFacts, isDaylight, isDryHour, modeOn } from "./day.ts";

export type SessionSlot = { date: LocalDate; startsAt: string; endsAt: string };
export type Quiet = Pick<PersonSettings, "quietStartHour" | "quietEndHour">;
type Span = { startsAt: string; endsAt: string };

/** Sessions start on the hour or half hour. */
const STEP_MINUTES = 30;
/** How finely a session's time is checked against quiet hours and daylight. */
const CHECK_MINUTES = 15;
const MINUTE = 60_000;
const MIDDAY = 12;
const EVENING = 17;
/** On a chosen day, the time a session goes first if it is allowed: after work on weekdays, mid-morning at weekends. */
const WEEKDAY_FROM_HOUR = 18;
const WEEKEND_FROM_HOUR = 10;
const WEEKEND: ReadonlySet<Weekday> = new Set([Weekday.sat, Weekday.sun]);

/** The Monday of the week `date` is in: a week is Monday to Sunday. */
export function weekOf(date: LocalDate): LocalDate {
  return addLocalDays(date, -WeekdayOrder.indexOf(weekdayOf(date)));
}

/** The days of the week starting `monday` that are not over by `today`. */
export function daysLeft(monday: LocalDate, today: LocalDate): LocalDate[] {
  return Array.from({ length: 7 }, (_, i) => addLocalDays(monday, i)).filter((d) => d >= today);
}

const overlaps = (a: Span, startsAt: Date, endsAt: Date) => new Date(a.startsAt) < endsAt && new Date(a.endsAt) > startsAt;

/** Every instant a session from `start` for `minutes` covers, a quarter of an hour apart, and its last minute. */
function checkpoints(start: Date, minutes: number): Date[] {
  const points = Array.from({ length: Math.ceil(minutes / CHECK_MINUTES) }, (_, i) => new Date(start.getTime() + i * CHECK_MINUTES * MINUTE));
  return [...points, new Date(start.getTime() + minutes * MINUTE - 1)];
}

function dayAllowed(facts: HouseFacts, routine: Pick<Routine, "conditions" | "days">, date: LocalDate, from: Date): boolean {
  if (modeOn(facts, date, from) !== null) return false;
  const { conditions, days } = routine;
  // Only on its own days, when it has any ("not Tuesdays or Thursdays").
  if (days.length > 0 && !days.includes(weekdayOf(date))) return false;
  const weekend = WEEKEND.has(weekdayOf(date));
  if (conditions.includes(RoutineCondition.weekdays) && weekend) return false;
  return !(conditions.includes(RoutineCondition.weekends) && !weekend);
}

function timeAllowed(facts: HouseFacts, routine: Pick<Routine, "owner" | "minutes" | "conditions">, quiet: Quiet, date: LocalDate, start: Date, taken: readonly Span[]): boolean {
  const end = new Date(start.getTime() + routine.minutes * MINUTE);
  const { conditions } = routine;
  if (conditions.includes(RoutineCondition.mornings) && end > atLocal(date, MIDDAY, 0, facts.timeZone)) return false;
  if (conditions.includes(RoutineCondition.evenings) && start < atLocal(date, EVENING, 0, facts.timeZone)) return false;
  const points = checkpoints(start, routine.minutes);
  if (points.some((p) => inQuietHours(quiet, p, facts.timeZone))) return false;
  if (conditions.includes(RoutineCondition.daylight) && !points.every((p) => isDaylight(facts, p))) return false;
  if (conditions.includes(RoutineCondition.dry) && !points.every((p) => isDryHour(facts, date, localHour(p, facts.timeZone)))) return false;
  const mine = facts.events.filter((e) => e.attendees.includes(routine.owner) || e.away.includes(routine.owner));
  return !mine.some((e) => overlaps({ startsAt: e.start, endsAt: e.end }, start, end)) && !taken.some((t) => overlaps(t, start, end));
}

/**
 * RTN-3 (PRO-8): every time on `dates` a session of `routine` may start, not before `from`, between the
 * start and end of the house's day, and not on top of `taken` (its owner's sessions already placed).
 */
export function allowedSessionGaps(facts: HouseFacts, routine: Pick<Routine, "owner" | "minutes" | "conditions" | "days">, quiet: Quiet, dates: readonly LocalDate[], from: Date, taken: readonly Span[]): SessionSlot[] {
  const gaps: SessionSlot[] = [];
  for (const date of dates) {
    if (!dayAllowed(facts, routine, date, from)) continue;
    for (let m = DAY_START_HOUR * 60; m + routine.minutes <= DAY_END_HOUR * 60; m += STEP_MINUTES) {
      const start = atLocal(date, Math.floor(m / 60), m % 60, facts.timeZone);
      if (start < from || !timeAllowed(facts, routine, quiet, date, start, taken)) continue;
      gaps.push({ date, startsAt: start.toISOString(), endsAt: new Date(start.getTime() + routine.minutes * MINUTE).toISOString() });
    }
  }
  return gaps;
}

/** The gap a session takes on a chosen day: the first from after work (mid-morning at weekends), else the first. */
function gapOn(gaps: readonly SessionSlot[], timeZone: string): SessionSlot | undefined {
  const first = gaps[0];
  if (first === undefined) return undefined;
  const fromHour = WEEKEND.has(weekdayOf(first.date)) ? WEEKEND_FROM_HOUR : WEEKDAY_FROM_HOUR;
  return gaps.find((g) => localHour(new Date(g.startsAt), timeZone) >= fromHour) ?? first;
}

/**
 * RTN-3: `count` sessions from the allowed gaps, at most one a day, spread over the days that have
 * room (three in a full week go on Tuesday, Thursday and Saturday). `missing` is how many had none.
 */
export function chooseSessions(gaps: readonly SessionSlot[], count: number, timeZone: string): { chosen: SessionSlot[]; missing: number } {
  const days = [...new Set(gaps.map((g) => g.date))].sort();
  const picked = days.length <= count ? days : Array.from({ length: count }, (_, i) => days[Math.floor(((i + 0.5) * days.length) / count)] ?? "");
  const chosen = picked.flatMap((d) => gapOn(gaps.filter((g) => g.date === d), timeZone) ?? []);
  return { chosen, missing: count - chosen.length };
}

/** "today at 18:00", "tomorrow at 07:30", "Saturday at 10:00". */
export function sessionWhen(startsAt: string, today: LocalDate, timeZone: string): string {
  const date = localDate(new Date(startsAt), timeZone);
  const ahead = daysBetween(today, date);
  const day = ahead === 0 ? "today" : ahead === 1 ? "tomorrow" : shortWeekday(date);
  return `${day} at ${clock(startsAt, timeZone)}`;
}

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh"];

/** "a third time" / "a third and fourth time": the sessions with no room, after the `placed` ones. */
export function missingWords(placed: number, missing: number): string {
  const names = Array.from({ length: missing }, (_, i) => ORDINALS[placed + i] ?? "");
  return `a ${names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`} time`;
}
