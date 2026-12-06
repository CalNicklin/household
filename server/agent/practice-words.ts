import { BacklogTag, type LocalDate, Meridiem, PartOfDay, Weekday, WeekdayOrder, type When } from "@household/contracts";
import type { NeededBy } from "../rules/deadline.ts";
import { addLocalDays, isRealDate, weekdayOf } from "../time.ts";

/**
 * The practice model's reading of words (QA-9): days, clock times, tags and deadlines, done with regular
 * expressions for the household's own phrasing, as a stand-in for what a real model reads into the
 * tools' typed fields. Only the practice model uses this: the house's tools and rules never read words.
 */

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"] as const;
const WEEKDAY_NAMES: Record<Weekday, readonly string[]> = {
  [Weekday.mon]: ["monday", "mon"],
  [Weekday.tue]: ["tuesday", "tues", "tue"],
  [Weekday.wed]: ["wednesday", "weds", "wed"],
  [Weekday.thu]: ["thursday", "thurs", "thur", "thu"],
  [Weekday.fri]: ["friday", "fri"],
  [Weekday.sat]: ["saturday", "sat"],
  [Weekday.sun]: ["sunday", "sun"],
};
// "nov" or "november"; "sep", "sept" or "september".
const MONTH = MONTHS.map((m) => `${m.slice(0, 3)}(?:${m.slice(3)})?${m === "september" ? "|sept" : ""}`).join("|");
const ORDINAL = "(?:st|nd|rd|th)?";

function monthNumber(word: string): number {
  return MONTHS.findIndex((m) => m.startsWith(word.slice(0, 3))) + 1;
}

/** The next time this day of the year comes round, today included. */
function nextOccurrence(month: number, day: number, today: LocalDate): LocalDate | null {
  if (month < 1 || day < 1 || day > 31) return null;
  const year = Number(today.slice(0, 4));
  const candidate = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const date = candidate < today ? `${year + 1}${candidate.slice(4)}` : candidate;
  return isRealDate(date) ? date : null;
}

function dateIn(text: string, today: LocalDate): LocalDate | null {
  const iso = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(text);
  if (iso !== null) {
    const date = `${iso[1]}-${iso[2]}-${iso[3]}`;
    return isRealDate(date) ? date : null;
  }
  const dayMonth = new RegExp(`\\b(\\d{1,2})${ORDINAL}\\s+(?:of\\s+)?(${MONTH})\\b`).exec(text);
  if (dayMonth?.[1] !== undefined && dayMonth[2] !== undefined) return nextOccurrence(monthNumber(dayMonth[2]), Number(dayMonth[1]), today);
  const monthDay = new RegExp(`\\b(${MONTH})\\s+(\\d{1,2})${ORDINAL}\\b`).exec(text);
  if (monthDay?.[1] !== undefined && monthDay[2] !== undefined) return nextOccurrence(monthNumber(monthDay[1]), Number(monthDay[2]), today);
  return null;
}

function weekdayIn(text: string): Weekday | null {
  for (const weekday of WeekdayOrder) {
    if (new RegExp(`\\b(${WEEKDAY_NAMES[weekday].join("|")})\\b`).test(text)) return weekday;
  }
  return null;
}

/**
 * PRO-2: the day someone means when they say when something is: "today", "tonight", "tomorrow", a
 * weekday ("Tuesday", "tue"), a date ("3 November", "Nov 3rd", "2026-11-03"), or both ("Tuesday 3
 * November"). A weekday or a date without a year is the next one, today included. null when it names
 * no day, or the weekday and the date disagree: the caller asks rather than guesses.
 */
export function dayIn(phrase: string, today: LocalDate): LocalDate | null {
  const text = phrase.toLowerCase();
  const date = dateIn(text, today);
  const weekday = weekdayIn(text);
  if (date !== null) return weekday === null || weekdayOf(date) === weekday ? date : null;
  if (weekday !== null) {
    for (let n = 0; n < 7; n++) {
      const d = addLocalDays(today, n);
      if (weekdayOf(d) === weekday) return d;
    }
  }
  if (/\btomorrow\b/.test(text)) return addLocalDays(today, 1);
  if (/\b(today|tonight|this evening)\b/.test(text)) return today;
  return null;
}

/**
 * HOU-156: the days a phrase spans, for a mode set ahead. "this weekend", "the weekend" or "weekend"
 * is the coming Saturday and Sunday (only Sunday when today is Sunday); anything else is the one day
 * `dayIn` reads. null when it names no day.
 */
export function daysIn(phrase: string, today: LocalDate): { from: LocalDate; to: LocalDate } | null {
  if (/\bweekend\b/i.test(phrase) && !/\bnext\b/i.test(phrase)) {
    if (weekdayOf(today) === Weekday.sun) return { from: today, to: today };
    const saturday = dayIn("saturday", today);
    return saturday === null ? null : { from: saturday, to: addLocalDays(saturday, 1) };
  }
  const day = dayIn(phrase, today);
  return day === null ? null : { from: day, to: day };
}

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

/** A clock time read from words, as `When.at`. */
export function atOf(clock: NonNullable<ReturnType<typeof clockWords>>): NonNullable<When["at"]> {
  return { hour: clock.hour, ...(clock.minute === 0 ? {} : { minute: clock.minute }), ...(clock.meridiem === undefined ? {} : { meridiem: clock.meridiem === "pm" ? Meridiem.pm : Meridiem.am }) };
}

/** The parts of the day as said, with no clock time. */
export const PARTS: readonly { words: RegExp; part: PartOfDay }[] = [
  { words: /\b(tonight|night)\b/, part: PartOfDay.tonight },
  { words: /\bevening\b/, part: PartOfDay.evening },
  { words: /\bafternoon\b/, part: PartOfDay.afternoon },
  { words: /\bmorning\b/, part: PartOfDay.morning },
  { words: /\b(noon|midday|lunchtime)\b/, part: PartOfDay.midday },
];

/** CAP-3: words that suggest each tag, as a real model would choose them. */
const CUES: Record<BacklogTag, RegExp> = {
  [BacklogTag.quick]: /\b(ring|call|email|text|order|book|descale|card|cards|renew online|quick|5 min|10 min|15 min)\b/i,
  [BacklogTag.short]: /\b(fix|service|clean|bleed|rake|sort|tidy|clear|wash the car|put up|hang)\b/i,
  [BacklogTag.halfDay]: /\b(loft|paint|garage|half[- ]day|redecorate|clear out)\b/i,
  [BacklogTag.daylight]: /\b(garden|gate|gutter|gutters|fence|shed|outside|rake|leaves|car|bike|hedge|lawn)\b/i,
  [BacklogTag.dry]: /\b(paint|gutter|gutters|bike|rake|leaves|lawn|mow|wash the car|fence|outside|shed)\b/i,
  [BacklogTag.bothHome]: /\b(gutter|gutters|ladder|both of us|together|heavy|move the|carry)\b/i,
  [BacklogTag.noKids]: /\b(loft|pictures|drill|oven|paint|thank[- ]you|wrap|presents|bike)\b/i,
  [BacklogTag.phoneCall]: /\b(ring|call|phone|plumber|electrician|council|book the car|mot|dentist|gp|doctor)\b/i,
  [BacklogTag.tripOut]: /\b(return|drop off|charity shop|tip|post office|pick up|collect|passport|shop for)\b/i,
  [BacklogTag.officeHours]: /\b(ring|call|plumber|council|mot|bank|gp|dentist|nursery|electrician|book)\b/i,
};

const DURATIONS: readonly BacklogTag[] = [BacklogTag.quick, BacklogTag.short, BacklogTag.halfDay];

/** CAP-3: the tags a job's words suggest, always with exactly one length (short when none is suggested). */
export function tagsFor(text: string): BacklogTag[] {
  const tags = new Set<BacklogTag>();
  for (const tag of Object.values(BacklogTag)) if (CUES[tag].test(text)) tags.add(tag);
  // At most one length: the longest one the words suggest.
  const durations = DURATIONS.filter((d) => tags.has(d));
  for (const d of durations.slice(0, -1)) tags.delete(d);
  if (durations.length === 0) tags.add(BacklogTag.short);
  return Object.values(BacklogTag).filter((t) => tags.has(t));
}

/** "by", "before" or "ahead of", then the words up to the next punctuation; a clock time's ":" or "." ("8:30") is not punctuation. */
const KEYWORD = /\b(by|before|ahead of)\s+((?:\d[:.]\d\d|[^,.;:!?()])+)/gi;
/** The words after the keyword name a day: a weekday, today, tomorrow, the weekend, a date, "the 12th". */
const NAMES_A_DAY = /^(?:(?:the|this|next)\s+)?(?:mon|tue|wed|thu|fri|sat|sun|today|tonight|tomorrow|weekend|\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/;
/** Where a deadline phrase stops: "by Friday so they can collect it" is about Friday. */
const PHRASE_END = /\s+(?:and|or|so|because|when|if|then|for|to|ready|in case)\b.*$/i;
/** "the 12th": a day of the month, with no month named. */
const DAY_OF_MONTH = /^(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)$/;

const pad2 = (n: number) => String(n).padStart(2, "0");

/** "the 12th": this month's if it is still to come (today included), else next month's. */
function dayOfMonth(day: number, today: LocalDate): LocalDate | null {
  const [year, month] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const thisMonth = `${year}-${pad2(month)}-${pad2(day)}`;
  const date = thisMonth >= today ? thisMonth : month === 12 ? `${year + 1}-01-${pad2(day)}` : `${year}-${pad2(month + 1)}-${pad2(day)}`;
  return isRealDate(date) ? date : null;
}

/** One deadline phrase as `neededBy`: its last day, and a time on it if one was said. null when it can't be settled. */
function neededByPhrase(keyword: string, phrase: string, today: LocalDate): NeededBy | null {
  // "next Friday" could be this week's or the one after: not settled, so no deadline.
  if (/^next\b/.test(phrase)) return null;
  // The weekend is needed by when it starts: all of the Friday before it.
  if (/\bweekend\b/.test(phrase)) {
    const weekend = daysIn(phrase, today);
    return weekend === null ? null : { on: addLocalDays(weekend.from, -1) };
  }
  const ordinal = DAY_OF_MONTH.exec(phrase);
  const day = ordinal?.[1] === undefined ? dayIn(phrase, today) : dayOfMonth(Number(ordinal[1]), today);
  if (day === null) return null;
  const clock = clockWords(phrase);
  const part = PARTS.find((p) => p.words.test(phrase))?.part;
  if (clock !== null || part !== undefined) return { on: day, ...(clock === null ? {} : { at: atOf(clock) }), ...(part === undefined ? {} : { part }) };
  // "by Friday" is all of Friday; "before Friday" and "ahead of Friday" end the day before.
  return { on: keyword === "by" ? day : addLocalDays(day, -1) };
}

/** HOU-178: the earliest deadline a job's words say, as `neededBy`, or null when they say none that can be settled. */
export function neededByIn(text: string, today: LocalDate): NeededBy | null {
  let found: { key: string; by: NeededBy } | null = null;
  for (const match of text.matchAll(KEYWORD)) {
    const phrase = (match[2] ?? "").replace(PHRASE_END, "").trim().toLowerCase();
    if (!NAMES_A_DAY.test(phrase)) continue;
    const by = neededByPhrase((match[1] ?? "").toLowerCase(), phrase, today);
    const key = by === null ? null : `${String(by.on)} ${by.at === undefined ? (by.part ?? "~") : pad2(by.at.hour)}`;
    if (by !== null && key !== null && (found === null || key < found.key)) found = { key, by };
  }
  return found?.by ?? null;
}
