/**
 * RTN-1: a routine read from a person's words: what it is, how many times a week, how long, and when
 * it suits. The agent only passes each routine's phrase as they said it (or as it is written in their
 * photo); these rules read the parts, so nothing about how often or how long is the model's guess.
 */
import { type LocalDate, RoutineCondition, RoutineConditionLabel, RoutineMinutes, type RoutineParts, RoutineTimesPerWeek, RoutineTitle } from "@household/contracts";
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

const DAY_NAMES = /\b(mon|tues|wednes|thurs|fri|satur|sun)days?\b/gi;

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
    // "every Monday and Thursday", "on Tuesdays, Thursdays and Saturdays": one session a named day.
    const days = new Set([...t.matchAll(DAY_NAMES)].map((m) => (m[1] ?? "").toLowerCase()));
    return days.size === 0 ? null : { value: days.size, words: /\b(?:every|on|each)?\s*((?:mon|tues|wednes|thurs|fri|satur|sun)days?(?:\s*(?:,|and|&)\s*)?)+/gi };
  },
  (t) => {
    const re = /\b(?:weekly|every\s+week|each\s+week)\b/i;
    return re.test(t) ? { value: 1, words: re } : null;
  },
];

const MINUTES: readonly ((text: string) => Read | null)[] = [
  (t) => {
    // "1 hour 30 minutes", "2 hrs and 15 min", "an hour 45"
    const re = /\b(\d+|an?|one|two|three|four)\s*(?:hours?|hrs?|h)\s*(?:and\s+)?(\d+)\s*(?:minutes?|mins?|m)?\b/i;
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
    const re = /\b(\d+)(?:\s*(?:-|–|to)\s*(\d+))?\s*(?:minutes?|mins?|m)\b/i;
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

/** Words around the parts that aren't the routine's name. */
const FILLER =
  /^(?:(?:please|can you|could you|i want to|i'd like to|i would like to|i need to|i should|help me|schedule(?: in)?|put in|book in|fit in|add|plan|do|go for an?|go for|go|get out on|get out for|for me|my)\s+)+|\b(?:for|about|around|roughly|approx(?:imately)?|at least|each|every|a|per|session|sessions|time|times|only|ideally)\s*$/i;

function tidyTitle(rest: string): string {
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
      .replace(/\b(?:for|about|around|of|on|in|at|when|if|and|with)\s*$/i, "")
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


/**
 * "guitar practice, three times a week, about 30 minutes" → { title: "Guitar practice", timesPerWeek: 3,
 * minutes: 30, conditions: [] }. Parts the words don't give are the defaults, shown to the person to fix
 * (RTN-1). Null when nothing is left to name the routine.
 */
export function readRoutine(phrase: string): RoutineParts | null {
  let rest = phrase.replace(/\s+/g, " ").trim();
  const frequency = first(FREQUENCY, rest);
  if (frequency !== null) rest = rest.replace(frequency.words, " ");
  const minutes = first(MINUTES, rest);
  if (minutes !== null) rest = rest.replace(minutes.words, " ");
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
  const title = tidyTitle(rest);
  if (title === "") return null;
  return {
    title,
    timesPerWeek: clamp(frequency?.value ?? ROUTINE_DEFAULTS.timesPerWeek, RoutineTimesPerWeek.min, RoutineTimesPerWeek.max),
    minutes: sessionMinutes(minutes?.value ?? ROUTINE_DEFAULTS.minutes),
    conditions: Object.values(RoutineCondition).filter((c) => conditions.includes(c)),
  };
}

const andList = (words: readonly string[]) => (words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`);

/** "3 times a week, 30 min, evenings": a routine's parts in words, as the chat reads them back (RTN-1). */
export function routineWords(r: Pick<RoutineParts, "timesPerWeek" | "minutes"> & { conditions?: readonly RoutineCondition[] }): string {
  const often = r.timesPerWeek === 1 ? "once a week" : r.timesPerWeek === 2 ? "twice a week" : r.timesPerWeek === 7 ? "every day" : `${r.timesPerWeek} times a week`;
  const long = r.minutes % 60 === 0 ? `${r.minutes / 60} hour${r.minutes === 60 ? "" : "s"}` : r.minutes > 60 ? `${Math.floor(r.minutes / 60)} h ${r.minutes % 60} min` : `${r.minutes} min`;
  const when = (r.conditions ?? []).map((c) => RoutineConditionLabel[c].toLowerCase());
  return when.length === 0 ? `${often}, ${long}` : `${often}, ${long}, ${andList(when)}`;
}

/** "Guitar practice, 3 times a week, 30 min; Bike ride, once a week, 2 hours, weekends": several, in one line. */
export function routinesWords(routines: readonly RoutineParts[]): string {
  return routines.map((r) => `${r.title}, ${routineWords(r)}`).join("; ");
}

/** "Guitar, Bike ride and Stretching". */
export function routineTitles(routines: readonly Pick<RoutineParts, "title">[]): string {
  return andList(routines.map((r) => r.title));
}

const NEGATION = /\b(?:not|no|never|drop|remove|take off|without|except|stop|don'?t|doesn'?t|needn'?t|isn'?t|aren'?t)\b[^,.;]*$/i;

/** In a change, the condition's own word is enough ("evenings only", "doesn't need to be dry"). */
const CHANGE_CONDITIONS: Record<RoutineCondition, RegExp> = {
  [RoutineCondition.daylight]: /\b(?:daylight|while\s+it'?s\s+light|before\s+(?:it\s+gets\s+)?dark)\b/i,
  [RoutineCondition.dry]: /\b(?:dry|not\s+raining)\b/i,
  [RoutineCondition.mornings]: /\b(?:mornings?|before\s+work)\b/i,
  [RoutineCondition.evenings]: /\b(?:evenings?|nights?|after\s+work)\b/i,
  [RoutineCondition.weekdays]: /\b(?:week\s*days?|monday\s+to\s+friday)\b/i,
  [RoutineCondition.weekends]: /\bweekends?\b/i,
};
const ANY_TIME = /\b(?:any\s*time|whenever|no conditions?|doesn'?t matter when|any day)\b/i;
const RENAME = /\b(?:call\s+it|rename\s+it(?:\s+to)?|name\s+it|change\s+the\s+name\s+to)\s+["“']?(.+?)["”']?[.!]*$/i;

/**
 * RTN-1: a change to a routine waiting to be saved, from what its owner said in the chat: "make it four
 * times a week", "45 minutes", "evenings only", "not at weekends", "any time", "call it guitar scales".
 * Only the parts the words name change. Null when the words change nothing the rules can read.
 */
export function readChange(phrase: string, current: Pick<RoutineParts, "conditions">): Partial<RoutineParts> | null {
  const rename = RENAME.exec(phrase);
  if (rename?.[1] !== undefined) {
    const title = tidyTitle(rename[1]);
    return title === "" ? null : { title };
  }
  const change: Partial<RoutineParts> = {};
  const frequency = first(FREQUENCY, phrase);
  if (frequency !== null) change.timesPerWeek = clamp(frequency.value, RoutineTimesPerWeek.min, RoutineTimesPerWeek.max);
  const minutes = first(MINUTES, phrase);
  if (minutes !== null) change.minutes = sessionMinutes(minutes.value);
  const named = new Set<RoutineCondition>();
  const removed = new Set<RoutineCondition>();
  for (const condition of Object.values(RoutineCondition)) {
    for (const m of phrase.matchAll(new RegExp(CHANGE_CONDITIONS[condition].source, "gi"))) {
      (NEGATION.test(phrase.slice(0, m.index)) ? removed : named).add(condition);
    }
  }
  if (ANY_TIME.test(phrase)) change.conditions = [];
  else if (named.size > 0 || removed.size > 0) {
    const kept = /\bonly\b/i.test(phrase) && named.size > 0 ? [] : current.conditions;
    const next = new Set([...kept, ...named].filter((c) => !removed.has(c)));
    change.conditions = Object.values(RoutineCondition).filter((c) => next.has(c));
  }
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
