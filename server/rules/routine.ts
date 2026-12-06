/**
 * RTN-1: a routine's parts, as code keeps them. The agent reads what someone said or wrote (their words,
 * or a photo of their plan) into typed parts (contracts `zRoutineFromWords`); these rules fill in what
 * they didn't say, keep each part within what a session can be, keep days and the weekdays/weekends
 * conditions in step, and read the parts back in words. Nothing here guesses at language.
 */
import { type LocalDate, type RoutineChangeFromWords, RoutineCondition, RoutineConditionLabel, type RoutineFromWords, RoutineMinutes, type RoutineParts, RoutineTimesPerWeek, Weekday, WeekdayLabel, WeekdayOrder } from "@household/contracts";
import { addLocalDays, startOfLocalDay } from "../time.ts";

/**
 * RTN-1: routines read back since the start of yesterday can still be answered, so routines read back at
 * 23:58 can be saved at 00:01. Only the latest unanswered ask is ever waiting (draftRoutines).
 */
export function waitingSince(today: LocalDate, timeZone: string): string {
  return startOfLocalDay(addLocalDays(today, -1), timeZone).toISOString();
}

/** What a routine is taken to be when the words don't say: once a week, half an hour, any free time. */
export const ROUTINE_DEFAULTS = { timesPerWeek: 1, minutes: 30 } as const;

export const WEEKDAYS: readonly Weekday[] = [Weekday.mon, Weekday.tue, Weekday.wed, Weekday.thu, Weekday.fri];
export const WEEKEND_DAYS: readonly Weekday[] = [Weekday.sat, Weekday.sun];

/** The days a routine may go on now: its own days, or those its weekdays or weekends condition allows. */
export function daysAllowed(conditions: readonly RoutineCondition[], days: readonly Weekday[]): Weekday[] {
  if (days.length > 0) return [...days];
  if (conditions.includes(RoutineCondition.weekdays)) return [...WEEKDAYS];
  if (conditions.includes(RoutineCondition.weekends)) return [...WEEKEND_DAYS];
  return [...WeekdayOrder];
}

export const sameList = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => b[i] === x);
const sameDays = (a: readonly Weekday[], b: readonly Weekday[]) => a.length === b.length && a.every((d) => b.includes(d));

/**
 * Days and the weekdays/weekends conditions said once: Monday to Friday is "weekdays", Saturday and
 * Sunday "weekends", every day is any day. Other days are kept as days.
 */
export function settleDays(conditions: readonly RoutineCondition[], days: readonly Weekday[]): Pick<RoutineParts, "conditions" | "days"> {
  const keep = new Set<RoutineCondition>(conditions.filter((c) => c !== RoutineCondition.weekdays && c !== RoutineCondition.weekends));
  const add = sameDays(days, WEEKDAYS) ? RoutineCondition.weekdays : sameDays(days, WEEKEND_DAYS) ? RoutineCondition.weekends : null;
  if (add !== null) keep.add(add);
  const kept = days.length === 7 || add !== null ? [] : WeekdayOrder.filter((d) => days.includes(d));
  return { conditions: Object.values(RoutineCondition).filter((c) => keep.has(c)), days: kept };
}

export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
/** A length in minutes as said, within what a session can be (RTN-1). */
export function sessionMinutes(minutes: number): number {
  return clamp(Math.round(minutes), RoutineMinutes.min, RoutineMinutes.max);
}

/** What the house assumed for a routine because the words didn't say (shown to the person to fix). */
export type Assumed = "timesPerWeek" | "minutes";

/** A routine's parts as kept, and what had to give: a part assumed, a length kept within a session's bounds, or fewer sessions than days allow. */
export type Kept<P> = { parts: P; assumed: Assumed[]; notes: string[] };

/**
 * Conditions that can never both hold on one session. Weekdays with weekends is every day; mornings with
 * evenings has no single time that is both, so neither is kept and the note says it may go at any time.
 */
const EXCLUSIVE: readonly (readonly [RoutineCondition, RoutineCondition, string])[] = [
  [RoutineCondition.weekdays, RoutineCondition.weekends, "so it may go on any day"],
  [RoutineCondition.mornings, RoutineCondition.evenings, "so it may go at any time of day: say mornings or evenings if one matters"],
];

/** Days and conditions as they will be kept, and the days they leave it. */
function daysAndConditions(conditions: readonly RoutineCondition[], days: readonly Weekday[], notes: string[]): Pick<RoutineParts, "conditions" | "days"> {
  const drop = new Set<RoutineCondition>();
  for (const [a, b, so] of EXCLUSIVE) {
    if (!conditions.includes(a) || !conditions.includes(b)) continue;
    drop.add(a).add(b);
    notes.push(`${RoutineConditionLabel[a].toLowerCase()} and ${RoutineConditionLabel[b].toLowerCase()} can't both hold, ${so}`);
  }
  const known = Object.values(RoutineCondition).filter((c) => conditions.includes(c) && !drop.has(c));
  const named = WeekdayOrder.filter((d) => days.includes(d));
  return named.length === 0 ? { conditions: known, days: [] } : settleDays(known, named);
}

/**
 * Days kept through a change that names none: a weekdays or weekends condition asked for now narrows
 * the days it already has to those (none left in them is all of them), so the condition isn't lost.
 */
function daysThrough(current: readonly Weekday[], conditions: readonly RoutineCondition[] | undefined): readonly Weekday[] {
  if (conditions === undefined || current.length === 0) return current;
  // Both together are every day: the days it has stay.
  if (conditions.includes(RoutineCondition.weekdays) && conditions.includes(RoutineCondition.weekends)) return current;
  const within = conditions.includes(RoutineCondition.weekdays) ? WEEKDAYS : conditions.includes(RoutineCondition.weekends) ? WEEKEND_DAYS : null;
  if (within === null) return current;
  const left = current.filter((d) => within.includes(d));
  return left.length === 0 ? within : left;
}

/** A name as the house lists it: no list punctuation or leading number, which would muddle "1. Workout; 2. MTB". */
function titleOf(title: string): string {
  // "2) Fingerboard" or "Run; 3. Yoga" lose their list numbers; "2.5k swim" keeps its 2.5.
  const plain = title
    .replace(/[;:]+/g, " ")
    .replace(/(^|\s)\d+\s*[.)](?=\s|$)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return plain === "" ? title.trim() : plain;
}

/** At most one session a day, so never more than the days it may go on. */
function fitted(timesPerWeek: number, where: Pick<RoutineParts, "conditions" | "days">, notes: string[]): number {
  const room = daysAllowed(where.conditions, where.days).length;
  if (timesPerWeek <= room) return timesPerWeek;
  notes.push(`${timesPerWeek} a week doesn't fit ${room} day${room === 1 ? "" : "s"} it may go on, at one a day, so it is ${room} a week`);
  return room;
}

function lengthOf(minutes: number, notes: string[]): number {
  const kept = sessionMinutes(minutes);
  if (kept !== minutes) notes.push(`a session is kept between ${RoutineMinutes.min} minutes and ${RoutineMinutes.max / 60} hours, so ${minutes} minutes is ${kept}`);
  return kept;
}

/**
 * RTN-1: a routine the agent read from someone's words, as the house will keep it. A part they didn't
 * give is the default (once a week, half an hour, any day) and is listed in `assumed`.
 */
export function routineFromWords(r: RoutineFromWords): Kept<RoutineParts> {
  const notes: string[] = [];
  const assumed: Assumed[] = [];
  if (r.timesPerWeek === undefined) assumed.push("timesPerWeek");
  if (r.minutes === undefined) assumed.push("minutes");
  const where = daysAndConditions(r.conditions ?? [], r.days ?? [], notes);
  const often = clamp(r.timesPerWeek ?? ROUTINE_DEFAULTS.timesPerWeek, RoutineTimesPerWeek.min, RoutineTimesPerWeek.max);
  return {
    parts: { title: titleOf(r.title), timesPerWeek: fitted(often, where, notes), minutes: lengthOf(r.minutes ?? ROUTINE_DEFAULTS.minutes, notes), ...where },
    assumed,
    notes,
  };
}

/**
 * RTN-1: a change the agent read from someone's words, applied to a routine waiting to be saved. Only
 * the parts given change; `parts` holds those that differ from `current`.
 */
export function changeFromWords(current: RoutineParts, change: Omit<RoutineChangeFromWords, "routine">): Kept<Partial<RoutineParts>> {
  const notes: string[] = [];
  const where = daysAndConditions(change.conditions ?? current.conditions, change.days ?? daysThrough(current.days, change.conditions), notes);
  const next: RoutineParts = {
    title: change.title === undefined ? current.title : titleOf(change.title),
    timesPerWeek: fitted(change.timesPerWeek ?? current.timesPerWeek, where, notes),
    minutes: change.minutes === undefined ? current.minutes : lengthOf(change.minutes, notes),
    ...where,
  };
  const parts: Partial<RoutineParts> = {};
  if (next.title !== current.title) parts.title = next.title;
  if (next.timesPerWeek !== current.timesPerWeek) parts.timesPerWeek = next.timesPerWeek;
  if (next.minutes !== current.minutes) parts.minutes = next.minutes;
  if (!sameList(next.conditions, current.conditions)) parts.conditions = next.conditions;
  if (!sameList(next.days, current.days)) parts.days = next.days;
  return { parts, assumed: [], notes };
}

const andList = (words: readonly string[]) => (words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`);

const orList = (words: readonly string[]) => andList(words).replace(/ and ([^,]*)$/, " or $1");

const plural = (ds: readonly Weekday[]) => ds.map((d) => `${WeekdayLabel[d]}s`);

/** "Tuesdays and Thursdays" (a session each), "Saturdays or Sundays" (a choice), "not Tuesdays or Thursdays" (most days). */
function daysWords(days: readonly Weekday[], timesPerWeek: number): string | null {
  if (days.length === 0 || days.length === 7) return null;
  if (days.length >= 5) return `not ${orList(plural(WeekdayOrder.filter((d) => !days.includes(d))))}`;
  return timesPerWeek >= days.length ? andList(plural(days)) : orList(plural(days));
}

/** "3 times a week, 30 min, evenings": a routine's parts in words, as the chat reads them back (RTN-1). */
export function routineWords(r: Pick<RoutineParts, "timesPerWeek" | "minutes"> & { conditions?: readonly RoutineCondition[]; days?: readonly Weekday[] }): string {
  const often = r.timesPerWeek === 1 ? "once a week" : r.timesPerWeek === 2 ? "twice a week" : r.timesPerWeek === 7 ? "every day" : `${r.timesPerWeek} times a week`;
  const long = r.minutes % 60 === 0 ? `${r.minutes / 60} hour${r.minutes === 60 ? "" : "s"}` : r.minutes > 60 ? `${Math.floor(r.minutes / 60)} h ${r.minutes % 60} min` : `${r.minutes} min`;
  const when = (r.conditions ?? []).map((c) => RoutineConditionLabel[c].toLowerCase());
  const days = daysWords(r.days ?? [], r.timesPerWeek);
  const parts = [often, long, ...(when.length === 0 ? [] : [andList(when)]), ...(days === null ? [] : [days])];
  return parts.join(", ");
}

/** "Guitar practice, 3 times a week, 30 min; Bike ride, once a week, 2 hours, weekends": several, in one line. */
export function routinesWords(routines: readonly RoutineParts[]): string {
  return routines.map((r) => `${r.title}, ${routineWords(r)}`).join("; ");
}

/** "1. Guitar practice: 3 times a week, 30 min; 2. MTB: …": routines waiting to be saved, numbered as change_routines names them. */
export function waitingRoutinesWords(routines: readonly RoutineParts[]): string {
  return routines.map((r, i) => `${i + 1}. ${r.title}: ${routineWords(r)}`).join("; ");
}

/** "Guitar, Bike ride and Stretching". */
export function routineTitles(routines: readonly Pick<RoutineParts, "title">[]): string {
  return andList(routines.map((r) => r.title));
}
