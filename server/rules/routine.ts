/**
 * RTN-1: a routine read from a person's words: what it is, how many times a week, how long, and when
 * it suits. The agent only passes each routine's phrase as they said it (or as it is written in their
 * photo); these rules read the parts, so nothing about how often or how long is the model's guess.
 */
import { type LocalDate, RoutineCondition, RoutineConditionLabel, RoutineMinutes, type RoutineParts, RoutineTimesPerWeek, RoutineTitle, Weekday, WeekdayLabel, WeekdayOrder } from "@household/contracts";
import { addLocalDays, startOfLocalDay } from "../time.ts";

/**
 * RTN-1: routines read back since the start of yesterday can still be answered, so routines read back at
 * 23:58 can be saved at 00:01. Only the latest unanswered ask is ever waiting (draftRoutines).
 */
export function waitingSince(today: LocalDate, timeZone: string): string {
  return startOfLocalDay(addLocalDays(today, -1), timeZone).toISOString();
}

/** What a routine is taken to be when the words don't say: once a week, half an hour, any free time. */
const ROUTINE_DEFAULTS = { timesPerWeek: 1, minutes: 30 } as const;

const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, once: 1, two: 2, twice: 2, three: 3, thrice: 3, four: 4, five: 5, six: 6, seven: 7 };
const NUMBER = "(\\d+|a|an|one|once|two|twice|three|thrice|four|five|six|seven)";
const numberOf = (word: string): number => NUMBER_WORDS[word.toLowerCase()] ?? Number(word);

/** Each rule, with the words it reads, so they can be taken out of the title. */
type Read = { value: number; words: RegExp };

const FREQUENCY: readonly ((text: string) => Read | null)[] = [
  (t) => {
    // "three times a week", "3x a week", "twice per week", "4 times weekly", "once a week"
    const re = new RegExp(`\\b${NUMBER}\\s*(?:x|×|times?)?\\s*(?:(?:a|per|each|every)\\s+week|weekly|(?:a|per)\\s+wk)\\b`, "i");
    const m = re.exec(t);
    return m?.[1] === undefined ? null : { value: numberOf(m[1]), words: re };
  },
  (t) => {
    const re = /\b(?:every\s*day|daily|each\s+day|every\s+single\s+day)\b/i;
    return re.test(t) ? { value: 7, words: re } : null;
  },
  (t) => {
    const re = /\bevery\s+other\s+day\b/i;
    return re.test(t) ? { value: 3, words: re } : null;
  },
  (t) => {
    const re = /\bevery\s+week\s*day\b|\bevery\s+weekday\b/i;
    return re.test(t) ? { value: 5, words: re } : null;
  },
  (t) => {
    const re = /\b(?:weekly|every\s+week|each\s+week)\b/i;
    return re.test(t) ? { value: 1, words: re } : null;
  },
];

const MINUTES: readonly ((text: string) => Read | null)[] = [
  (t) => {
    // "1 hour 30 minutes", "2 hrs and 15 min", "an hour 45"; never "1.5hrs 2 x per week".
    const re = /(?<![\d.])\b(\d+|an?|one|two|three|four)\s*(?:hours?|hrs?|h)\s*(?:and\s+)?(\d+)(?!\s*(?:x|×|times?|per|a\s+week)\b)\s*(?:minutes?|mins?|m)?\b/i;
    const m = re.exec(t);
    if (m?.[1] === undefined || m[2] === undefined) return null;
    return { value: (Number.isNaN(Number(m[1])) ? numberOf(m[1]) : Number(m[1])) * 60 + Number(m[2]), words: re };
  },
  (t) => {
    const re = /\b(?:an?|one)\s+hour\s+and\s+a\s+half\b|\b(?:1\.5|one and a half)\s*(?:hours?|hrs?)\b/i;
    return re.test(t) ? { value: 90, words: re } : null;
  },
  (t) => {
    const re = /\bhalf\s+an?\s+hour\b/i;
    return re.test(t) ? { value: 30, words: re } : null;
  },
  (t) => {
    // "20-30 minutes", "45 mins", "30min": a range is its longer end, so the time set aside is enough.
    const re = /(?<![\d.])\b(\d+)(?:\s*(?:-|–|to)\s*(\d+))?\s*(?:minutes?|mins?|m)\b/i;
    const m = re.exec(t);
    if (m?.[1] === undefined) return null;
    return { value: Math.max(Number(m[1]), Number(m[2] ?? 0)), words: re };
  },
  (t) => {
    // "2 hours", "an hour", "1.5 hrs", "1-2 hours"
    const re = /\b(\d+(?:\.\d+)?|an?|one|two|three|four)(?:\s*(?:-|–|to)\s*(\d+(?:\.\d+)?))?\s*(?:hours?|hrs?|h)\b/i;
    const m = re.exec(t);
    if (m?.[1] === undefined) return null;
    const hours = Math.max(Number.isNaN(Number(m[1])) ? numberOf(m[1]) : Number(m[1]), Number(m[2] ?? 0));
    return { value: Math.round(hours * 60), words: re };
  },
];

const CONDITIONS: Record<RoutineCondition, RegExp> = {
  [RoutineCondition.daylight]: /\b(?:in\s+(?:the\s+)?daylight|daylight|while\s+it'?s\s+light|before\s+(?:it\s+gets\s+)?dark|in\s+the\s+light)\b/i,
  [RoutineCondition.dry]: /\b(?:when\s+it'?s\s+dry|if\s+it'?s\s+dry|in\s+dry\s+weather|dry\s+weather|dry\s+days?|not\s+raining|no\s+rain|when\s+it'?s\s+not\s+raining)\b/i,
  [RoutineCondition.mornings]: /\b(?:in\s+the\s+mornings?|mornings?|before\s+work|early)\b/i,
  [RoutineCondition.evenings]: /\b(?:in\s+the\s+evenings?|evenings?|after\s+work|at\s+night|nights?)\b/i,
  [RoutineCondition.weekdays]: /\b(?:on\s+)?(?:week\s*days?|monday\s+to\s+friday|mon-fri)\b/i,
  [RoutineCondition.weekends]: /\b(?:at\s+(?:the\s+)?weekends?|on\s+(?:the\s+)?weekends?|weekends?)\b/i,
};

/** Words that rule a condition out rather than ask for it: "not at weekends", "no evenings". */
const RULED_OUT = "\\b(?:not|no|never|except|without|avoid(?:ing)?)\\s+(?:(?:in|at|on|during)\\s+(?:the\\s+)?)?";
/** Ruling one of these out is asking for the other. */
const OPPOSITE: Partial<Record<RoutineCondition, RoutineCondition>> = {
  [RoutineCondition.weekends]: RoutineCondition.weekdays,
  [RoutineCondition.weekdays]: RoutineCondition.weekends,
};

/**
 * A day as said or written: "Tuesday", "Tuesdays", "tue", "Tues", "thurs", "Thursday's", "Sat.". A short
 * one counts only where it is plainly a day (see readDays), so "a walk in the sun" names no day.
 */
const DAY = "\\b(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)(?:'?s)?\\.?(?![a-z])";
const DAY_OF: Record<string, Weekday> = { mo: Weekday.mon, tu: Weekday.tue, we: Weekday.wed, th: Weekday.thu, fr: Weekday.fri, sa: Weekday.sat, su: Weekday.sun };
const dayOf = (word: string): Weekday => DAY_OF[word.slice(0, 2).toLowerCase()] ?? Weekday.mon;
/** Between days in a list ("Tue, Thu", "Tuesdays and Thursdays", "tue or Thursdays", "Tue/Thu", "Sat & Sun"). */
const DAY_JOIN = "\\s*(?:,\\s*(?:and\\s+|or\\s+)?|&|/|\\+|\\band\\b|\\bor\\b|\\bnor\\b)\\s*(?:on\\s+)?";
/** "Monday to Friday", "Mon-Fri", "Tuesday through Thursday": every day between. */
const DAY_RANGE = "\\s*(?:-|–|to|through|thru|till|until)\\s*";
const DAY_LIST = new RegExp(`${DAY}(?:(?:${DAY_JOIN}|${DAY_RANGE})${DAY})*`, "gi");
/** Words before a list that say it is days: "on tue", "every Sat", "except Sun", "not Tue". */
const DAY_LEAD = /\b(?:on|every|each|only|except|not|no|never|but|bar|nor|apart\s+from|other\s+than|excluding)\s+$/i;
/** Words that rule days out: "I can't do MTB on tue or Thursdays", "not Tuesdays", "busy on Fridays". */
const DAYS_RULED_OUT = /\b(?:not|no|never|except|excluding|bar|apart\s+from|other\s+than|can'?t|cannot|can\s+not|couldn'?t|won'?t|don'?t|isn'?t|aren'?t|unable|busy|avoid(?:ing)?|without)\b/i;
const WEEKDAYS: readonly Weekday[] = [Weekday.mon, Weekday.tue, Weekday.wed, Weekday.thu, Weekday.fri];
const WEEKEND_DAYS: readonly Weekday[] = [Weekday.sat, Weekday.sun];

type DaysRead = {
  /** Days asked for ("on Tuesdays and Thursdays"). */
  named: Weekday[];
  /** Days ruled out ("not Tue or Thu"). */
  ruledOut: Weekday[];
  /** The days named were choices ("Saturday or Sunday"), not one session each. */
  either: boolean;
  /** The words read, with the lead words before each list, to take out of the title. */
  words: { start: number; end: number }[];
};

/** The days in one list, as named: a range is every day between its ends. */
function listDays(list: string): Weekday[] {
  const tokens = [...list.matchAll(new RegExp(DAY, "gi"))];
  const out: Weekday[] = [];
  tokens.forEach((t, i) => {
    const day = dayOf(t[0]);
    const prev = tokens[i - 1];
    const between = prev === undefined ? "" : list.slice((prev.index ?? 0) + prev[0].length, t.index);
    if (prev !== undefined && new RegExp(`^${DAY_RANGE}$`, "i").test(between)) {
      for (let d = WeekdayOrder.indexOf(dayOf(prev[0])) + 1; d !== WeekdayOrder.indexOf(day); d = (d + 1) % 7) out.push(WeekdayOrder[d] ?? day);
    }
    out.push(day);
  });
  return out;
}

/**
 * The days of the week the words name, and whether each list is asked for or ruled out. A list ruled
 * out has a word like "not" or "can't" before it in its clause ("I can't do MTB on tue or Thursdays");
 * "but" starts a new clause ("not Mondays but Tuesdays are fine"). A short day name on its own counts
 * only after a word like "on" or "every", so "in the sun" and "I sat" are not days.
 */
function readDays(text: string): DaysRead {
  const out: DaysRead = { named: [], ruledOut: [], either: false, words: [] };
  for (const m of text.matchAll(DAY_LIST)) {
    const list = m[0];
    const start = m.index;
    const before = text.slice(0, start);
    const lead = DAY_LEAD.exec(before);
    const tokens = [...list.matchAll(new RegExp(DAY, "gi"))];
    const plain = tokens.length > 1 || /day/i.test(list) || lead !== null;
    if (!plain) continue;
    const clause = before.split(/[.;!?]|\bbut\b|\bhowever\b/i).at(-1) ?? "";
    const days = listDays(list);
    if (DAYS_RULED_OUT.test(clause)) out.ruledOut.push(...days);
    else {
      out.named.push(...days);
      // "Saturday or Sunday", "Monday to Friday": days it may go on, not a session on each.
      if (/\bor\b/i.test(list) || days.length > tokens.length) out.either = true;
    }
    out.words.push({ start: start - (lead?.[0].length ?? 0), end: start + list.length });
  }
  out.named = WeekdayOrder.filter((d) => out.named.includes(d));
  out.ruledOut = WeekdayOrder.filter((d) => out.ruledOut.includes(d));
  return out;
}

/** The text without the words read. */
function without(text: string, spans: readonly { start: number; end: number }[]): string {
  let out = text;
  for (const s of spans.toSorted((a, b) => b.start - a.start)) out = `${out.slice(0, s.start)} ${out.slice(s.end)}`;
  return out;
}

/** The days a routine may go on now: its own days, or those its weekdays or weekends condition allows. */
function daysAllowed(conditions: readonly RoutineCondition[], days: readonly Weekday[]): Weekday[] {
  if (days.length > 0) return [...days];
  if (conditions.includes(RoutineCondition.weekdays)) return [...WEEKDAYS];
  if (conditions.includes(RoutineCondition.weekends)) return [...WEEKEND_DAYS];
  return [...WeekdayOrder];
}

const sameList = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => b[i] === x);
const sameDays = (a: readonly Weekday[], b: readonly Weekday[]) => a.length === b.length && a.every((d) => b.includes(d));

/**
 * Days and the weekdays/weekends conditions said once: Monday to Friday is "weekdays", Saturday and
 * Sunday "weekends", every day is any day. Other days are kept as days.
 */
function settleDays(conditions: readonly RoutineCondition[], days: readonly Weekday[]): Pick<RoutineParts, "conditions" | "days"> {
  const others: RoutineCondition[] = conditions.filter((c) => c !== RoutineCondition.weekdays && c !== RoutineCondition.weekends);
  const add: RoutineCondition[] = sameDays(days, WEEKDAYS) ? [RoutineCondition.weekdays] : sameDays(days, WEEKEND_DAYS) ? [RoutineCondition.weekends] : [];
  const kept = days.length === 7 || add.length > 0 ? [] : WeekdayOrder.filter((d) => days.includes(d));
  return { conditions: Object.values(RoutineCondition).filter((c) => others.includes(c) || add.includes(c)), days: kept };
}

/** Words around the parts that aren't the routine's name. */
const FILLER =
  /^(?:(?:please|can you|could you|i want to|i'd like to|i would like to|i need to|i should|help me|schedule(?: in)?|put in|book in|fit in|add|plan|do|go for an?|go for|go|get out on|get out for|for me|my)\s+)+|\b(?:for|about|around|roughly|approx(?:imately)?|at least|each|every|a|per|session|sessions|time|times|only|ideally)\s*$/i;

/** A word left at the end once the parts after it are read out ("guitar for", "ride on"). */
const LEFT_OVER = /\b(?:for|about|around|of|on|in|at|when|if|and|with)\s*$/i;

/** `whole`: nothing was read out of it, so a last word like "in" is the name's own ("Working in"). */
function tidyTitle(rest: string, whole = false): string {
  let t = rest
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    // A dash with space beside it separates ("Guitar - 3x a week"); a hyphen in a word doesn't ("Tai-chi").
    .replace(/\s*[,;:–—]+\s*|\s+-+\s*|\s*-+\s+|^-+|-+$/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
  for (let i = 0; i < 6; i++) {
    const before = t;
    t = t
      .replace(/^[,.\s]+|[,.\s!?]+$/g, "")
      .replace(FILLER, "")
      .replace(LEFT_OVER, (word) => (whole ? word : ""))
      .trim();
    if (t === before) break;
  }
  t = t.replace(/(?:,\s*)+/g, ", ").replace(/^,\s*|,\s*$/g, "").trim();
  // A name, not a paragraph: cut at the last whole word that fits.
  if (t.length > RoutineTitle.maxChars) t = t.slice(0, RoutineTitle.maxChars + 1).replace(/\s+\S*$/, "").replace(/[,.\s]+$/, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function first(rules: readonly ((text: string) => Read | null)[], text: string): Read | null {
  for (const rule of rules) {
    const read = rule(text);
    if (read !== null) return read;
  }
  return null;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** A length in minutes as said, within what a session can be (RTN-1). */
export function sessionMinutes(minutes: number): number {
  return clamp(Math.round(minutes), RoutineMinutes.min, RoutineMinutes.max);
}


/** Typed or dictated text as the rules read it: one kind of apostrophe ("can’t" is "can't"), single spaces. */
function plainText(phrase: string): string {
  return phrase.replace(/[’‘`]/g, "'").replace(/\s+/g, " ").trim();
}

/**
 * "guitar practice, three times a week, about 30 minutes" → { title: "Guitar practice", timesPerWeek: 3,
 * minutes: 30, conditions: [], days: [] }. Parts the words don't give are the defaults, shown to the person to fix
 * (RTN-1). Null when nothing is left to name the routine.
 */
export function readRoutine(phrase: string): RoutineParts | null {
  let rest = plainText(phrase);
  const frequency = first(FREQUENCY, rest);
  if (frequency !== null) rest = rest.replace(frequency.words, " ");
  const minutes = first(MINUTES, rest);
  if (minutes !== null) rest = rest.replace(minutes.words, " ");
  const days = readDays(rest);
  rest = without(rest, days.words);
  const conditions: RoutineCondition[] = [];
  for (const condition of Object.values(RoutineCondition)) {
    // "not at weekends", "no evenings": ruled out, never asked for. Not at weekends is on weekdays.
    const negated = new RegExp(`${RULED_OUT}(?:${CONDITIONS[condition].source})`, "gi");
    if (negated.test(rest)) {
      rest = rest.replace(negated, " ");
      const opposite = OPPOSITE[condition];
      if (opposite !== undefined) conditions.push(opposite);
      continue;
    }
    const re = CONDITIONS[condition];
    if (!re.test(rest)) continue;
    conditions.push(condition);
    rest = rest.replace(new RegExp(re.source, "gi"), " ");
  }
  // "every weekday" is five sessions on weekdays.
  if (frequency?.value === 5 && /\bweek\s*day\b/i.test(phrase) && !conditions.includes(RoutineCondition.weekdays)) conditions.push(RoutineCondition.weekdays);
  const title = tidyTitle(rest, rest === plainText(phrase));
  if (title === "") return null;
  // "on Tuesdays and Thursdays" is a session each; "Saturday or Sunday" is a choice; "not Tue or Thu" leaves the rest.
  const allowed = (days.named.length > 0 ? days.named : days.ruledOut.length > 0 ? daysAllowed(conditions, []) : []).filter((d) => !days.ruledOut.includes(d));
  const settled = allowed.length === 0 ? { conditions: Object.values(RoutineCondition).filter((c) => conditions.includes(c)), days: [] } : settleDays(conditions, allowed);
  const named = days.named.length > 0 && !days.either ? allowed.length : null;
  const often = frequency?.value ?? named ?? ROUTINE_DEFAULTS.timesPerWeek;
  return {
    title,
    // At most one session a day, so never more than the days it may go on.
    timesPerWeek: clamp(Math.min(often, daysAllowed(settled.conditions, settled.days).length), RoutineTimesPerWeek.min, RoutineTimesPerWeek.max),
    minutes: sessionMinutes(minutes?.value ?? ROUTINE_DEFAULTS.minutes),
    ...settled,
  };
}

const andList = (words: readonly string[]) => (words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`);

const orList = (words: readonly string[]) => andList(words).replace(/ and ([^,]*)$/, " or $1");

/** "Tuesdays and Thursdays" (a session each), "Saturdays or Sundays" (a choice), "not Tuesdays or Thursdays" (most days). */
function daysWords(days: readonly Weekday[], timesPerWeek: number): string | null {
  if (days.length === 0 || days.length === 7) return null;
  const plural = (ds: readonly Weekday[]) => ds.map((d) => `${WeekdayLabel[d]}s`);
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

/** "Guitar, Bike ride and Stretching". */
export function routineTitles(routines: readonly Pick<RoutineParts, "title">[]): string {
  return andList(routines.map((r) => r.title));
}

const NEGATION = /\b(?:not|no|never|drop|remove|take off|without|except|stop|can'?t|cannot|don'?t|doesn'?t|needn'?t|isn'?t|aren'?t)\b[^,.;]*$/i;

/** In a change, the condition's own word is enough ("evenings only", "doesn't need to be dry"). */
const CHANGE_CONDITIONS: Record<RoutineCondition, RegExp> = {
  [RoutineCondition.daylight]: /\b(?:daylight|while\s+it'?s\s+light|before\s+(?:it\s+gets\s+)?dark)\b/i,
  [RoutineCondition.dry]: /\b(?:dry|not\s+raining)\b/i,
  [RoutineCondition.mornings]: /\b(?:mornings?|before\s+work)\b/i,
  [RoutineCondition.evenings]: /\b(?:evenings?|nights?|after\s+work)\b/i,
  [RoutineCondition.weekdays]: /\b(?:week\s*days?|monday\s+to\s+friday)\b/i,
  [RoutineCondition.weekends]: /\bweekends?\b/i,
};
const ANY_TIME = /\b(?:any\s*time|whenever|no conditions?|doesn'?t matter when|any\s+day(?:\s+of\s+the\s+week)?|any\s+days)\b/i;
const RENAME = /\b(?:call\s+it|rename\s+it(?:\s+to)?|name\s+it|change\s+the\s+name\s+to)\s+["“']?(.+?)["”']?[.!]*$/i;

/**
 * RTN-1: a change to a routine waiting to be saved, from what its owner said in the chat: "make it four
 * times a week", "45 minutes", "evenings only", "not at weekends", "I can't do it on tue or Thursdays",
 * "any time", "call it guitar scales".
 * Only the parts the words name change. Null when the words change nothing the rules can read.
 */
export function readChange(phrase: string, current: Pick<RoutineParts, "timesPerWeek" | "conditions" | "days">): Partial<RoutineParts> | null {
  const text = plainText(phrase);
  const rename = RENAME.exec(text);
  if (rename?.[1] !== undefined) {
    const title = tidyTitle(rename[1]);
    return title === "" ? null : { title };
  }
  const change: Partial<RoutineParts> = {};
  // How often first, and out of the way, so "1.5hrs 2 x per week" is 90 minutes twice a week.
  const frequency = first(FREQUENCY, text);
  const rest = frequency === null ? text : text.replace(frequency.words, " ");
  const minutes = first(MINUTES, rest);
  if (minutes !== null) change.minutes = sessionMinutes(minutes.value);
  const days = readDays(rest);
  const words = without(rest, days.words);
  const named = new Set<RoutineCondition>();
  const removed = new Set<RoutineCondition>();
  for (const condition of Object.values(RoutineCondition)) {
    for (const m of words.matchAll(new RegExp(CHANGE_CONDITIONS[condition].source, "gi"))) {
      (NEGATION.test(words.slice(0, m.index)) ? removed : named).add(condition);
    }
  }
  let conditions = current.conditions;
  let allowedDays = current.days;
  if (ANY_TIME.test(text)) {
    conditions = [];
    allowedDays = [];
  } else if (named.size > 0 || removed.size > 0) {
    const kept = /\bonly\b/i.test(text) && named.size > 0 ? [] : current.conditions;
    const next = new Set([...kept, ...named].filter((c) => !removed.has(c)));
    conditions = Object.values(RoutineCondition).filter((c) => next.has(c));
    // "not at weekends" also takes Saturday and Sunday off its days.
    if (removed.has(RoutineCondition.weekends)) allowedDays = allowedDays.filter((d) => !WEEKEND_DAYS.includes(d));
    if (removed.has(RoutineCondition.weekdays)) allowedDays = allowedDays.filter((d) => !WEEKDAYS.includes(d));
  }
  // "on Tuesdays and Thursdays" are its days now; "I can't do it on tue or Thursdays" takes those off the days it had.
  let sessionsADay: number | null = null;
  if (days.named.length > 0 || days.ruledOut.length > 0) {
    const next = (days.named.length > 0 ? days.named : daysAllowed(conditions, allowedDays)).filter((d) => !days.ruledOut.includes(d));
    if (next.length > 0) {
      ({ conditions, days: allowedDays } = settleDays(conditions, next));
      if (days.named.length > 0 && !days.either) sessionsADay = next.length;
    }
  }
  if (!sameList(conditions, current.conditions)) change.conditions = conditions;
  if (!sameList(allowedDays, current.days)) change.days = allowedDays;
  // At most one session a day: never more than the days it may go on.
  const often = Math.min(frequency?.value ?? sessionsADay ?? current.timesPerWeek, daysAllowed(conditions, allowedDays).length);
  if (frequency !== null || often !== current.timesPerWeek) change.timesPerWeek = clamp(often, RoutineTimesPerWeek.min, RoutineTimesPerWeek.max);
  return Object.keys(change).length === 0 ? null : change;
}

const titleWords = (title: string) => title.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);

/**
 * RTN-1: which of the routines waiting to be saved someone means: the only one, or the one whose name
 * their words name most. Null when that isn't clear, so the house asks which rather than guessing.
 */
export function whichRoutine<R extends Pick<RoutineParts, "title">>(words: string, waiting: readonly R[]): R | null {
  if (waiting.length === 1) return waiting[0] ?? null;
  const said = new Set(titleWords(words));
  const scored = waiting.map((r) => ({ r, score: titleWords(r.title).filter((w) => said.has(w)).length }));
  const best = Math.max(0, ...scored.map((s) => s.score));
  const top = scored.filter((s) => s.score === best);
  return best > 0 && top.length === 1 ? (top[0]?.r ?? null) : null;
}
