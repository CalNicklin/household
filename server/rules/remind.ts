import { type LocalDate, type Person, type Reminder, ReminderStatus, Section } from "@household/contracts";
import { addLocalDays, localDate, localTime, longDate } from "../time.ts";
import { nameOf } from "./day.ts";

/** CAP-10: when a reminder is for: a day, and a time of day or none ("later today"). */
export type ReminderWhen = { date: LocalDate; time: string | null };

/** "Priya", "Priya & Tom": who a reminder is for, in the order the house lists them. */
export function reminderPeople(r: Pick<Reminder, "for">, people: readonly Person[]): string {
  return people
    .filter((p) => r.for.includes(p.id))
    .map((p) => nameOf(people, p.id))
    .join(" & ");
}

/**
 * CAP-10: where a reminder sits on a day's screen. On its own day: Later today until its time, Now
 * from then on; with no time, Later today all day. On the day before it, Tomorrow. Not on any other day.
 */
export function reminderSection(r: Pick<Reminder, "date" | "time">, date: LocalDate, now: Date, timeZone: string): Section | null {
  if (r.date === addLocalDays(date, 1)) return Section.tomorrow;
  if (r.date !== date) return null;
  return isDue(r, now, timeZone) ? Section.now : Section.later;
}

/** CAP-10: a reminder with a time is due once that time has come on its day (or its day has passed). */
export function isDue(r: Pick<Reminder, "date" | "time">, now: Date, timeZone: string): boolean {
  if (r.time === null) return false;
  const today = localDate(now, timeZone);
  return r.date < today || (r.date === today && r.time <= localTime(now, timeZone));
}

/** A closed reminder's state, said in a list. */
export const CLOSED_WORD: Readonly<Record<Exclude<ReminderStatus, "open">, string>> = {
  [ReminderStatus.done]: "done",
  [ReminderStatus.moved]: "on the Backlog",
  [ReminderStatus.cancelled]: "cancelled",
};

/** "today", "tomorrow" or "Wednesday 4 November". */
export const reminderDayWords = (date: LocalDate, today: LocalDate) => (date === today ? "today" : date === addLocalDays(today, 1) ? "tomorrow" : longDate(date));

