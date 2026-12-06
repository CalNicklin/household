import { type LocalDate, Meridiem, PartOfDay, type ReminderChangeFromWords, ReminderDay, type ReminderWhenFromWords } from "@household/contracts";
import { clockWords } from "../rules/remind.ts";
import { dayIn } from "../rules/day-words.ts";
import { addLocalDays } from "../time.ts";

/**
 * The practice model's reading of reminders (QA-9): what a real model reads from someone's words into
 * the reminder tools' typed fields, done with regular expressions for the household's own phrasing.
 * Only the practice model uses this; the tools and the rules never parse language (PRO-8).
 */

/** A day named in a way `dayIn` could not settle ("Tuesday 4 November" when the 4th is a Wednesday). */
const NAMES_A_DAY = /\b(mon|tues?|wed(?:nes)?|thur?s?|fri|satur|sun)(day)?\b|\b\d{1,2}(st|nd|rd|th)?\s+(of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\b20\d{2}-\d{2}-\d{2}\b/;
const SAYS_TODAY = /\b(today|tonight|tomorrow)\b/;

const PARTS: readonly { words: RegExp; part: PartOfDay }[] = [
  { words: /\b(tonight|night)\b/, part: PartOfDay.tonight },
  { words: /\bevening\b/, part: PartOfDay.evening },
  { words: /\bafternoon\b/, part: PartOfDay.afternoon },
  { words: /\bmorning\b/, part: PartOfDay.morning },
  { words: /\b(noon|midday|lunchtime)\b/, part: PartOfDay.midday },
];

/** "in an hour", "in 20 minutes", "in half an hour": minutes from now, or null. */
function minutesFromNow(text: string): number | null {
  if (/\bin\s+half\s+an\s+hour\b/.test(text)) return 30;
  const span = /\bin\s+(an?|\d+)\s+(hour|hr|minute|min)s?\b/.exec(text);
  if (span === null) return null;
  const count = span[1] === "a" || span[1] === "an" ? 1 : Number(span[1]);
  return (span[2] ?? "").startsWith("h") ? count * 60 : count;
}

/**
 * When a reminder is for, as typed fields: the day ("today", "tomorrow" or the date), the clock time as
 * said, the part of the day, or minutes from now. Only what was said. null when it names a day that
 * can't be settled ("Tuesday 4 November" when the 4th is a Wednesday): the practice model asks which.
 */
export function whenFromPhrase(phrase: string | null, today: LocalDate): ReminderWhenFromWords | null {
  const text = (phrase ?? "").toLowerCase().trim();
  const inMinutes = minutesFromNow(text);
  if (inMinutes !== null) return { inMinutes };
  const date = dayIn(text, today);
  if (date === null && NAMES_A_DAY.test(text)) return null;
  const day = date === null ? undefined : date === today ? ReminderDay.today : date === addLocalDays(today, 1) ? ReminderDay.tomorrow : date;
  const clock = clockWords(text);
  const partOfDay = PARTS.find((p) => p.words.test(text))?.part;
  return {
    ...(day === undefined ? {} : { day }),
    ...(clock === null ? {} : { clock: { hour: clock.hour, minute: clock.minute, ...(clock.meridiem === undefined ? {} : { meridiem: clock.meridiem === "pm" ? Meridiem.pm : Meridiem.am }) } }),
    ...(partOfDay === undefined ? {} : { partOfDay }),
  };
}

/** A change to a reminder's time as typed fields, or null for a day that can't be settled. "later" with no time takes the time off. */
export function changeFromPhrase(phrase: string, today: LocalDate): Omit<ReminderChangeFromWords, "reminder"> | null {
  const when = whenFromPhrase(phrase, today);
  if (when === null) return null;
  const noTime = when.clock === undefined && when.inMinutes === undefined && /\b(later|no time|any ?time|sometime)\b/i.test(phrase);
  return noTime ? { ...when, noTime: true } : when;
}

/** One reminder in the prompt's "Reminders coming up" line, as the practice model reads it back. */
export type ListedReminder = { n: number; dayWords: string; date: LocalDate; time: string | null; text: string; closed: boolean; about: boolean };

/** "1. Wednesday 4 November (2026-11-04) at 09:00: Check BoyBoy's nap (cancelled) (About); 2. …" → the reminders listed. */
export function listedReminders(line: string | null): ListedReminder[] {
  if (line === null) return [];
  const out: ListedReminder[] = [];
  for (const item of line.split(/;\s*(?=\d+\.\s)/)) {
    const m = /^(\d+)\.\s+(.+?) \((\d{4}-\d{2}-\d{2})\)(?: at (\d{2}:\d{2}))?: (.*)$/.exec(item.trim());
    if (m?.[1] === undefined || m[2] === undefined || m[3] === undefined || m[5] === undefined) continue;
    let text = m[5];
    const about = text.endsWith(" (About)");
    if (about) text = text.slice(0, -" (About)".length);
    const closed = / \((?:done|on the Backlog|cancelled)\)$/.exec(text);
    if (closed !== null) text = text.slice(0, closed.index);
    out.push({ n: Number(m[1]), dayWords: m[2], date: m[3], time: m[4] ?? null, text, closed: closed !== null, about });
  }
  return out;
}

/** Words that say which reminder, not what it is about. */
const NOT_ABOUT = new Set(
  "the a an my our your his her their this that these those one ones reminder reminders remind me us it for to on at in of and about please can you could set i we cancel delete remove scrap drop change move make push bring earlier later instead o'clock oclock clock am pm today tonight tomorrow morning afternoon evening night monday tuesday wednesday thursday friday saturday sunday".split(" "),
);

/** The words in what they said that say what a reminder is about. */
const aboutWords = (text: string) => (text.match(/[a-z][a-z']+/g) ?? []).map((w) => w.replace(/'s$/, "")).filter((w) => w.length >= 3 && !NOT_ABOUT.has(w));

/** HOU-177: whether what they said picks reminders out at all (a day, a time or what it's about), unlike "that one". */
export function saysWhich(which: string): boolean {
  const text = which.toLowerCase();
  return NAMES_A_DAY.test(text) || SAYS_TODAY.test(text) || clockWords(text) !== null || aboutWords(text).length > 0;
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * HOU-174: which of the listed reminders a person means ("the BoyBoy reminder", "the 9 o'clock one",
 * "Wednesday's reminder"). Every reminder that fits what they said: one is the one, none or several
 * means asking, never guessing. A day or clock time in what they said narrows it; so do the words.
 */
export function matchReminders<R extends Pick<ListedReminder, "text" | "date" | "time">>(listed: readonly R[], which: string, today: LocalDate): R[] {
  const text = which.toLowerCase();
  let found = [...listed];
  if (NAMES_A_DAY.test(text) || SAYS_TODAY.test(text)) {
    // A day said but not settled matches nothing: ask.
    const day = dayIn(text, today);
    if (day === null) return [];
    found = found.filter((r) => r.date === day);
  }
  const clock = clockWords(text);
  if (clock !== null) {
    const hours = clock.meridiem === undefined ? [clock.hour % 24, (clock.hour + 12) % 24] : [(clock.hour % 12) + (clock.meridiem === "pm" ? 12 : 0)];
    found = found.filter((r) => r.time !== null && hours.some((h) => r.time === `${pad(h)}:${pad(clock.minute)}`));
  }
  const words = aboutWords(text);
  if (words.length === 0) return found;
  const score = (r: R) => words.filter((w) => r.text.toLowerCase().includes(w)).length;
  const best = Math.max(0, ...found.map(score));
  return best === 0 ? [] : found.filter((r) => score(r) === best);
}

/** "09:00 Wednesday 4 November: Check BoyBoy's nap", for asking which one. */
const line = (r: ListedReminder) => `${r.time === null ? "" : `${r.time} `}${r.dayWords}: ${r.text}`;

/**
 * The reminders a change or cancel names, by their numbers, or what to ask instead, as a real model
 * would: the one they're looking at when it fits what they said; else the one open reminder that fits;
 * else (HOU-177) the closed ones that fit, so the house says what became of them; else ask which.
 */
export function whichListed(listed: readonly ListedReminder[], which: string, today: LocalDate): { numbers: number[] } | { say: string } {
  const seen = listed.find((r) => r.about);
  if (seen !== undefined && matchReminders([seen], which, today).length === 1) return { numbers: [seen.n] };
  const open = listed.filter((r) => !r.closed);
  const found = matchReminders(open, which, today);
  const [only] = found;
  if (found.length === 1 && only !== undefined) return { numbers: [only.n] };
  if (found.length === 0) {
    const closed = listed.filter((r) => r.closed);
    const gone = matchReminders(closed, which, today);
    if (gone.length > 0 && (saysWhich(which) || closed.length === 1)) return { numbers: gone.map((r) => r.n) };
  }
  if (open.length === 0) return { say: "There are no reminders coming up." };
  const list = (found.length > 1 ? found : open).map(line).join("; ");
  return { say: found.length > 1 ? `Which one? ${list}. Say its time or what it's about.` : `I couldn't tell which reminder you mean. Coming up: ${list}.` };
}
