import { type LocalDate, type Reminder, type ReminderOccurrence, zReminderOccurrence } from "@household/contracts";
import { addLocalDays, atLocal, localDate, localTime, startOfLocalDay } from "../time.ts";
import { cronTimes, cronTimesBetween } from "./when.ts";

/**
 * GT-14: a repeating reminder (one with a cron) is stored at its next occurrence. It shows and messages
 * on that occurrence as a one-off does (CAP-10), and moves on to the one after only when that occurrence
 * is over: Done on it, its day has ended, or a later one of its times has come. Rules only.
 */

type Stored = Pick<Reminder, "date" | "time">;

/** The instant an occurrence stands for: its time on its day, or with no time (changed to none), the end of its day. */
function instantOf(o: Stored, timeZone: string): Date {
  if (o.time === null) return new Date(startOfLocalDay(addLocalDays(o.date, 1), timeZone).getTime() - 1);
  const [h, m] = o.time.split(":").map(Number);
  return atLocal(o.date, h ?? 0, m ?? 0, timeZone);
}

const occurrenceAt = (at: Date, timeZone: string): ReminderOccurrence => ({ date: localDate(at, timeZone), time: localTime(at, timeZone) });

/** GT-14: the occurrence that comes after `o`, by the cron in the house's time zone; null when it never comes round again. */
export function nextOccurrence(cron: string, o: Stored, timeZone: string): ReminderOccurrence | null {
  const [next] = cronTimes(cron, instantOf(o, timeZone), timeZone, 1);
  return next === undefined ? null : occurrenceAt(next, timeZone);
}

/**
 * GT-14: where a repeating reminder should be now, or null to leave it where it is. Its occurrence
 * stays (on Today, under Now once due) for the rest of its day, until a later one of its times comes.
 * Once it is over, it moves to the latest of its times already come today (due, so it is messaged), or
 * else the next still to come. Occurrences missed while nothing ran are not caught up one by one.
 */
export function caughtUp(r: Pick<Reminder, "date" | "time" | "cron">, now: Date, timeZone: string): ReminderOccurrence | null {
  if (r.cron === null) return null;
  const today = localDate(now, timeZone);
  const stored = instantOf(r, timeZone);
  const [next] = cronTimes(r.cron, stored, timeZone, 1);
  if (next === undefined || (r.date >= today && next > now)) return null;
  const from = new Date(Math.max(stored.getTime() + 1, startOfLocalDay(today, timeZone).getTime()));
  const [to] = [...cronTimesBetween(r.cron, from, now, timeZone).reverse(), ...cronTimes(r.cron, now, timeZone, 1)];
  return to === undefined ? null : occurrenceAt(to, timeZone);
}

/**
 * GT-14: what a repeating reminder's buttons carry: its occurrence as a value ("2026-11-02T07:00"), so a
 * tap names the one it was about. Nothing for a one-off, whose buttons stay as they are.
 */
export const tapValue = (r: Pick<Reminder, "date" | "time" | "cron">): { value: string } | Record<string, never> => (r.cron === null || r.time === null ? {} : { value: `${r.date}T${r.time}` });

/** GT-14: what the screen adds to a repeating reminder's reason; nothing for a one-off. */
export const repeatWords = (r: Pick<Reminder, "cron">): string => (r.cron === null ? "" : ", repeating");

/** GT-14: the occurrence a button's value names, or null when it names none (a one-off's, or a day). */
export function occurrenceIn(value: string | null): ReminderOccurrence | null {
  const [date, time, ...rest] = (value ?? "").split("T");
  const parsed = zReminderOccurrence.safeParse({ date, time });
  return rest.length === 0 && parsed.success ? parsed.data : null;
}

/** GT-14: whether a repeating reminder is still at this occurrence (a tap on one already past changes nothing). */
export const isAt = (r: Stored, o: { date: LocalDate; time: string | null }): boolean => r.date === o.date && r.time === o.time;
