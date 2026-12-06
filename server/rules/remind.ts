import { type LocalDate, Meridiem, PartOfDay, type Person, type Reminder, type ReminderChangeFromWords, ReminderDay, ReminderStatus, type ReminderWhenFromWords, Section, Weekday } from "@household/contracts";
import { addLocalDays, localDate, localTime, longDate, weekdayOf } from "../time.ts";
import { adultsOf, nameOf } from "./day.ts";

/** CAP-10: when a reminder is for: a day, and a time of day or none ("later today"). */
export type ReminderWhen = { date: LocalDate; time: string | null };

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

/** Times of day said in words, with no clock time: what each one means (a backlog item's deadline reads these). */
export const PART_OF_DAY: readonly { words: RegExp; time: string }[] = [
  { words: /\btonight\b/, time: PART_OF_DAY_TIME.tonight },
  { words: /\bevening\b/, time: PART_OF_DAY_TIME.evening },
  { words: /\bafternoon\b/, time: PART_OF_DAY_TIME.afternoon },
  { words: /\bmorning\b/, time: PART_OF_DAY_TIME.morning },
  { words: /\b(noon|midday|lunchtime)\b/, time: PART_OF_DAY_TIME.midday },
];

/** A date written out, whose digits are never a clock time. */
const WRITTEN_DATE = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/;

/**
 * A clock time as written: "8pm", "at 8", "8:30", "9 o'clock", or run together as people type it on a
 * phone ("730", "1915"; HOU-174). The hour, the minute, and am or pm if it was said.
 */
export function clockWords(text: string): { hour: number; minute: number; meridiem: "am" | "pm" | undefined } | null {
  const explicit = /\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/.exec(text);
  const bare =
    explicit ??
    /\bat\s+(\d{1,2})(?:[:.](\d{2}))?\b/.exec(text) ??
    /\b(\d{1,2})[:.](\d{2})\b/.exec(text) ??
    /\b(\d{1,2})()\s*o'?clock\b/.exec(text) ??
    // "make it 730": three or four digits standing alone, never part of a date ("4 Nov 2026", "2026-11-04", "4/11/2026").
    (WRITTEN_DATE.test(text) ? null : /(?<![\d:./-])\b(\d{1,2})(\d{2})\b(?![:./-]?\d)/.exec(text));
  if (bare === null) return null;
  const hour = Number(bare[1]);
  const minute = bare[2] === undefined || bare[2] === "" ? 0 : Number(bare[2]);
  if (hour > 23 || minute > 59) return null;
  const said = explicit?.[3];
  return { hour, minute, meridiem: said === "am" || said === "pm" ? said : undefined };
}

/**
 * A clock time in the phrase: "8pm", "at 8", "8:30", "20:00". An hour with no am or pm is read as
 * people say it: "tonight at 8" and "at 3" are afternoon or evening, "morning at 8" is morning, and
 * otherwise the next 7 to 12 o'clock still to come today (in the morning on a later day).
 */
export function clockIn(text: string, evening: boolean, morning: boolean, nowTime: string | null): string | null {
  const said = clockWords(text);
  return said === null ? null : clockTime(said, evening, morning, nowTime);
}

/**
 * CAP-10: a clock time as said (an hour, minutes, and am or pm if said) as a time of day. An hour with
 * no am or pm is read as people say it: "tonight at 8" and "at 3" are afternoon or evening, "morning at
 * 8" is morning, and otherwise the next 7 to 12 o'clock still to come today (in the morning on a later day).
 * null for a time that can't be (13 o'clock pm).
 */
function clockTime(said: { hour: number; minute?: number | undefined; meridiem?: Meridiem | undefined }, evening: boolean, morning: boolean, nowTime: string | null): string | null {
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

const isWeekday = (day: ReminderWhenFromWords["day"]): day is Weekday => day !== undefined && (Object.values(Weekday) as string[]).includes(day);

/** PRO-2: the day a reminder's day means: today, tomorrow, the next such weekday (today included), or the date itself. */
export function dayOf(day: ReminderWhenFromWords["day"], today: LocalDate): LocalDate {
  if (day === undefined || day === ReminderDay.today) return today;
  if (day === ReminderDay.tomorrow) return addLocalDays(today, 1);
  if (!isWeekday(day)) return day;
  for (let n = 0; n < 7; n++) {
    const d = addLocalDays(today, n);
    if (weekdayOf(d) === day) return d;
  }
  return today;
}

/** Whether the model read anything about a time of day (a clock time, a part of the day, or "in an hour"). */
const saysATime = (w: ReminderWhenFromWords) => w.clock !== undefined || w.partOfDay !== undefined || w.inMinutes !== undefined;

/**
 * CAP-10: when a reminder is for, from what the model read: nothing, or just today, is later today with
 * no time; a day is that day; a clock time or a part of the day gives a time too, read by the same rules
 * as everywhere (`clockTime`, `PART_OF_DAY_TIME`); "in an hour" is an hour from now. A part of the day
 * already over today ("tonight" at ten past nine) is later today with no time. `onDate` is the day used
 * when none was said (a reminder's own day, when it is re-timed). null for a clock time that can't be.
 */
export function whenFromWords(w: ReminderWhenFromWords, now: Date, timeZone: string, onDate?: LocalDate): ReminderWhen | null {
  const today = localDate(now, timeZone);
  if (w.inMinutes !== undefined) {
    const at = new Date(now.getTime() + w.inMinutes * 60_000);
    return { date: localDate(at, timeZone), time: localTime(at, timeZone) };
  }
  const date = w.day === undefined ? (onDate ?? today) : dayOf(w.day, today);
  // Today's weekday with a time ("Monday at 9am", "Monday morning" said on Monday afternoon): today if that
  // time is still to come, read as any time today is; once it has gone, next week's.
  if (date === today && isWeekday(w.day) && (w.clock !== undefined || w.partOfDay !== undefined)) {
    const todays = whenFromWords({ ...w, day: ReminderDay.today }, now, timeZone);
    if (todays === null || (todays.time !== null && todays.time > localTime(now, timeZone))) return todays;
    return whenFromWords({ ...w, day: undefined }, now, timeZone, addLocalDays(today, 7));
  }
  const evening = w.partOfDay === PartOfDay.evening || w.partOfDay === PartOfDay.tonight || w.partOfDay === PartOfDay.afternoon;
  const morning = w.partOfDay === PartOfDay.morning;
  if (w.clock !== undefined) {
    const time = clockTime(w.clock, evening, morning, date === today ? localTime(now, timeZone) : null);
    return time === null ? null : { date, time };
  }
  if (w.partOfDay === undefined) return { date, time: null };
  const time = PART_OF_DAY_TIME[w.partOfDay];
  return date === today && time <= localTime(now, timeZone) ? { date, time: null } : { date, time };
}

/**
 * HOU-174: a reminder's new day and time, from what the model read of a change: a day with no time keeps
 * its time; a time with no day keeps its day; `noTime` takes the time off. null when the change says
 * nothing about when, or a clock time that can't be.
 */
export function retimeFromWords(w: Omit<ReminderChangeFromWords, "reminder">, r: Pick<Reminder, "date" | "time">, now: Date, timeZone: string): ReminderWhen | null {
  const today = localDate(now, timeZone);
  if (w.noTime === true) return { date: w.day === undefined ? r.date : dayOf(w.day, today), time: null };
  if (saysATime(w)) return whenFromWords(w, now, timeZone, r.date);
  if (w.day === undefined) return null;
  const date = dayOf(w.day, today);
  // "Move it to Monday" on Monday after its time: next Monday's, as for a reminder set.
  const gone = date === today && isWeekday(w.day) && r.time !== null && r.time <= localTime(now, timeZone);
  return { date: gone ? addLocalDays(today, 7) : date, time: r.time };
}

/**
 * CAP-10: who a reminder is for. "me" is the person asking, "us" (or "we", "everyone", "both") is every
 * adult, and anyone else by name. Names that are not one of the house's adults come back in `unknown`
 * for the caller to ask about; it never guesses who someone is.
 */
export function reminderFor(who: readonly string[], asker: string | null, people: readonly Person[]): { ids: string[]; unknown: string[] } {
  const adults = adultsOf(people);
  const ids = new Set<string>();
  const unknown: string[] = [];
  for (const raw of who) {
    const word = raw.trim().toLowerCase();
    if (word === "") continue;
    if (["me", "i", "myself"].includes(word)) {
      if (asker === null) unknown.push(raw);
      else ids.add(asker);
      continue;
    }
    if (["us", "we", "both", "both of us", "everyone", "all of us"].includes(word)) {
      for (const a of adults) ids.add(a.id);
      continue;
    }
    const match = adults.find((a) => a.name.toLowerCase() === word || a.id === word);
    if (match === undefined) unknown.push(raw.trim());
    else ids.add(match.id);
  }
  if (ids.size === 0 && unknown.length === 0 && asker !== null) ids.add(asker);
  return { ids: [...ids], unknown };
}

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
