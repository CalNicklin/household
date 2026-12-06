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

/**
 * A reminder's words as the list shows them: on one line, with no ";" (the next item), and brackets for
 * its own parentheses, so words someone else wrote (an email's) can never pass for a new prompt line or
 * the house's own "(cancelled)" and "(About)" marks.
 */
const listText = (text: string) =>
  text
    // Look-alikes ("（About）", "；") first become the characters they look like; invisible ones go.
    .normalize("NFKC")
    .replace(/\p{Cf}+/gu, "")
    .replace(/[\p{Cc}\u2028\u2029]+/gu, " ")
    .replace(/;/g, ",")
    .replace(/\(/g, "[")
    .replace(/\)/g, "]")
    .trim();

/**
 * HOU-174: the reminders a change or cancel can name, numbered as the tools take them, for the prompt:
 * "1. Wednesday 4 November (2026-11-04) at 09:00: Check BoyBoy's nap; 2. today (2026-11-02): Lock the shed
 * (cancelled)". A closed one is marked, so the house can say what became of it; the one this message is
 * about is marked too. No ";" inside an item, which would read as the next.
 */
export function remindersListWords(listed: readonly Reminder[], today: LocalDate, about: string | null): string {
  return listed
    .map((r, i) => {
      const state = r.status === ReminderStatus.open ? "" : ` (${CLOSED_WORD[r.status]})`;
      const mark = about === `reminder:${r.id}` ? " (About)" : "";
      return `${i + 1}. ${reminderDayWords(r.date, today)} (${r.date})${r.time === null ? "" : ` at ${r.time}`}: ${listText(r.text)}${state}${mark}`;
    })
    .join("; ");
}
