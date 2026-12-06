/**
 * The practice household's model (QA-9). A deterministic AI SDK language model that turns the
 * household's phrasing into the same tool calls a real model makes, so every journey runs end to
 * end in tests and CI with no network and no cost. It goes through the same Mastra loop.
 */
import {
  APICallError,
  type LanguageModelV4,
  type LanguageModelV4CallOptions,
  type LanguageModelV4Content,
  type LanguageModelV4FinishReason,
  type LanguageModelV4StreamPart,
  type LanguageModelV4Usage,
} from "@ai-sdk/provider";
import { ActAction, ConfirmAnswer, ContactRole, HandlerKind, Limits, ModeKind, Practice, ReminderDay, type RoutineParts, ViewKind, Weekday } from "@household/contracts";
import { dayIn, daysIn } from "../rules/day-words.ts";
import { clockWords } from "../rules/remind.ts";
import { guessTags } from "../rules/tags.ts";
import { readOrder } from "./practice-orders.ts";
import { changeFromPhrase, listedReminders, whenFromPhrase, whichListed } from "./practice-reminders.ts";
import { readChange, readRoutine, whichRoutine } from "./practice-routines.ts";

type Call = { tool: string; input: Record<string, unknown> };
/** What the practice model does with a message: call tools, or (as a real model would) just ask. */
type Ask = { say: string };

const zeroUsage = (input: number, output: number): LanguageModelV4Usage => ({
  inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: output, text: output, reasoning: 0 },
});

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((p: unknown) => (typeof p === "object" && p !== null && "text" in p && typeof p.text === "string" ? p.text : ""))
      .join("");
  return "";
}

const field = (prompt: string, name: string): string | null => {
  // The message is always the last field and may span lines (emails).
  const m = name === "Message" ? /^Message: ([\s\S]*)$/m.exec(prompt) : new RegExp(`^${name}: (.*)$`, "m").exec(prompt);
  return m?.[1]?.trim() ?? null;
};

/** The In view sections the house lists, as the prompt names them. */
const Section = { people: "People", contacts: "Contacts", reminders: "Reminders", routines: "Routines waiting to save", lists: "Lists" } as const;

/** One thing In view, as the practice model reads the prompt: its number, its section, its line, and whether it is the About. */
type Seen = { n: number; section: string; line: string; about: boolean };

/** GT-4: the prompt's numbered In view list. */
function inViewOf(prompt: string): Seen[] {
  const at = prompt.indexOf("\nIn view:\n");
  if (at === -1) return [];
  const end = prompt.indexOf("\nMessage: ", at);
  const out: Seen[] = [];
  let section = "";
  for (const line of prompt.slice(at + "\nIn view:\n".length, end === -1 ? undefined : end).split("\n")) {
    const header = /^\[(.+)\]$/.exec(line);
    if (header?.[1] !== undefined) {
      section = header[1];
      continue;
    }
    const item = /^(\d+)\. (.*)$/.exec(line);
    if (item?.[1] === undefined || item[2] === undefined) continue;
    const about = item[2].endsWith(" (About)");
    out.push({ n: Number(item[1]), section, line: about ? item[2].slice(0, -" (About)".length) : item[2], about });
  }
  return out;
}

/** GT-6: the seven tools' names. */
const Tool = { add: "add", schedule: "schedule", change: "change", remove: "remove", act: "act", look: "look", confirm: "confirm" } as const;

const cleanCapture = (text: string) =>
  text
    .replace(/^(remind me to|reminder:|todo:|to do:|we should|we need to|i need to|need to|don'?t forget to|must)\s+/i, "")
    .replace(/[.!]+$/, "")
    .replace(/^./, (c) => c.toUpperCase());

const SHOP_OUT = /\b(?:we(?:'re| are|'ve| have)?|i(?:'m| am)?)\s+(?:out of|running low on|low on|run out of|nearly out of)\s+(.+)$/i;
// HOU-148: "get the printer working", "buy a new kettle", "get the bins out" are jobs, not groceries:
// a named thing ("the", "a", "my"…) after the verb is something to do, captured whole and never split
// into shop items — unless it is a grocery quantity ("a loaf of bread", "a pint of milk").
const QUANTITY = "(?:a|an)\\s+(?:loaf|pint|litre|dozen|bag|bottle|box|pack|packet|tin|jar|tub|carton|bunch)\\b";
const SHOP_NEED = new RegExp(
  `^(?:we )?(?:need|buy|get|grab|pick up)\\s+(?:some |more )?(?!to\\b)(?!(?!${QUANTITY})(?:the|a|an|my|our|your|his|her|their|this|that)\\b)(.+?)(?:\\s+from the (?:shop|supermarket))?$`,
  "i",
);
const JOB = /\b(working|fixed|repaired|serviced|sorted|connected|set up|installed|replaced|done)\b/i;
const SHOP_ADD = /\b(?:add|put)\s+(.+?)\s+(?:to|in|on)\s+the\s+(?:next\s+)?(?:shop|shopping|basket|order|ocado|supermarket)\b/i;
const LIST_ADD = /\badd\s+(.+?)\s+to\s+(?:the\s+)?(.+?)\s+list\b/i;

const splitItems = (s: string) =>
  s
    .replace(/[.!?]+$/, "")
    .split(/\s*(?:,|\band\b|&)\s*/i)
    .map((x) => x.trim().replace(/^(some|more|a|an)\s+/i, ""))
    .filter((x) => x.length > 0);

// CAP-10: "remind me / us / Tom to…", "don't let me forget to… tonight". Who, then (optionally) when, then the thing.
const REMIND = /^(?:please\s+)?(?:can you\s+)?(?:remind\s+((?:me|us|[a-z]+)(?:(?:\s*,\s*|\s+and\s+)(?:me|us|[a-z]+))*)|don'?t\s+let\s+(me|us)\s+forget)\b\s*(.*)$/i;
const WHEN = /\b(every (?:day|weekday|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|tonight|this (?:evening|afternoon|morning)|tomorrow(?: (?:morning|afternoon|evening|night))?|later(?: today| on)?|at \d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?|in (?:an?|\d+|half an?) (?:hours?|minutes?|mins?)|(?:on )?(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i;

/** The adults In view, by name, and which one is asking. */
function adultsIn(view: readonly Seen[]): { n: number; name: string; you: boolean }[] {
  return view.filter((i) => i.section === Section.people).map((i) => ({ n: i.n, name: i.line.replace(/ \(you\)$/, ""), you: i.line.endsWith(" (you)") }));
}

const orList = (words: readonly string[]) => (words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} or ${words.at(-1) ?? ""}`);

/** "me", "us" and names, as `who`: names by their number In view. null when a name is nobody here. */
function whoOf(said: readonly string[], view: readonly Seen[]): (string | number)[] | null {
  const adults = adultsIn(view);
  const out: (string | number)[] = [];
  for (const w of said) {
    const lower = w.toLowerCase();
    if (lower === "me" || lower === "us") out.push(lower);
    else {
      const adult = adults.find((a) => a.name.toLowerCase() === lower);
      if (adult === undefined) return null;
      out.push(adult.n);
    }
  }
  return out;
}

const WEEKDAY_NUMBERS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/** CAP-10 / GT-14: "every Monday at 7", "every weekday at 7:30pm" → a five-field cron, or null when no time was said. */
function cronOf(phrase: string): string | null {
  const text = phrase.toLowerCase();
  const clock = clockWords(text);
  if (clock === null) return null;
  const hour = clock.meridiem === undefined ? clock.hour : (clock.hour % 12) + (clock.meridiem === "pm" ? 12 : 0);
  const days = /\bevery weekday\b/.test(text) ? "1-5" : /\bevery day\b/.test(text) ? "*" : [...text.matchAll(/\b(mon|tues|wednes|thurs|fri|satur|sun)day/g)].map((m) => WEEKDAY_NUMBERS[(m[1] ?? "").slice(0, 3)]).join(",");
  return `${clock.minute} ${hour} * * ${days === "" ? "*" : days}`;
}

/** The reminder tools' `when` fields, from what the practice model read. */
function whenOf(fields: (NonNullable<ReturnType<typeof whenFromPhrase>> & { noTime?: boolean | undefined }) | null): Record<string, unknown> {
  if (fields === null) return {};
  return {
    ...(fields.day === undefined ? {} : { on: fields.day }),
    ...(fields.clock === undefined ? {} : { at: { hour: fields.clock.hour, ...(fields.clock.minute === 0 ? {} : { minute: fields.clock.minute }), ...(fields.clock.meridiem === undefined ? {} : { meridiem: fields.clock.meridiem }) } }),
    ...(fields.partOfDay === undefined ? {} : { part: fields.partOfDay }),
    ...(fields.inMinutes === undefined ? {} : { inMinutes: fields.inMinutes }),
    ...(fields.noTime === true ? { noTime: true } : {}),
  };
}

/** "remind us to discuss Wise Owls tonight" → schedule a reminder, a question, or null. */
function remindCall(text: string, today: string, view: readonly Seen[]): Call | Ask | null {
  const m = REMIND.exec(text.trim());
  if (m === null) return null;
  const said = (m[1] ?? m[2] ?? "me").split(/\s*,\s*|\s+and\s+/i).filter((w) => w !== "");
  let rest = (m[3] ?? "").replace(/[.!]+$/, "").trim();
  let when: string | null = null;
  // "remind me at 8 to call Mum": the time comes before "to".
  const before = /^(.*?)\s+(?:to|about)\s+(.*)$/i.exec(rest);
  if (before?.[1] !== undefined && before[2] !== undefined && WHEN.test(before[1])) {
    when = before[1];
    rest = before[2];
  } else {
    rest = rest.replace(/^(?:to|about)\s+/i, "");
    const w = WHEN.exec(rest);
    if (w !== null) {
      when = rest.slice(w.index).trim();
      rest = rest.slice(0, w.index).trim();
    }
  }
  if (rest === "") return null;
  const who = whoOf(said, view);
  if (who === null) return { say: `Who should I remind? I can remind ${orList(adultsIn(view).map((a) => a.name))}, or "us" for everyone.` };
  const what = rest.replace(/^./, (c) => c.toUpperCase());
  // GT-14: "every Monday at 7" repeats: a cron, and nothing else in when.
  if (when !== null && /\bevery\b/i.test(when)) {
    const cron = cronOf(when);
    if (cron === null) return { say: "What time should it be?" };
    return { tool: Tool.schedule, input: { kind: HandlerKind.reminder, what, who, when: { cron } } };
  }
  const fields = whenFromPhrase(when, today);
  if (fields === null) return { say: `Which day do you mean? I couldn't tell from "${when ?? ""}".` };
  return { tool: Tool.schedule, input: { kind: HandlerKind.reminder, what, who, when: whenOf(fields) } };
}

// HOU-174: "cancel the 9 o'clock BoyBoy reminder", "make the BoyBoy reminder 7:30", "move that reminder to Thursday".
const CANCEL_REMINDER = /^(?:please\s+)?(?:can you\s+)?(?:cancel|delete|remove|scrap|drop)\s+(.*\breminder)\b/i;
const CHANGE_REMINDER = /^(?:please\s+)?(?:can you\s+)?(?:make|move|change|re-?time|push|bring|put)\s+(.*?\breminder)\b\s*(?:to|for|at)?\s*(.+?)[.!]*$/i;

// HOU-177: "mak eit" as typed on a phone.
const CHANGE_IT = /^(.*?\breminder)\b.*?\b(?:mak\s?e\s?it|change it to|move it to)\s+(.+?)[.!]*$/i;

/**
 * A person asking to change or cancel a reminder they already have: change or remove naming them by their
 * numbers In view, a question when it can't tell which, or null.
 */
function reminderChangeCall(text: string, view: readonly Seen[], today: string): Call | Ask | null {
  // "make a reminder to…", "set a new reminder": setting one, never changing one already set.
  if (/\b(?:a|an|new|another)\s+reminder\b/i.test(text)) return null;
  const cancel = CANCEL_REMINDER.exec(text.trim());
  // Cal's own words (2 Nov): "BoyBoy reminder on Wednesday 4th should be earlier than 9 - make it 730".
  const change = cancel === null ? (CHANGE_REMINDER.exec(text.trim()) ?? (/^remind\b/i.test(text.trim()) ? null : CHANGE_IT.exec(text.trim()))) : null;
  const which = cancel?.[1] ?? change?.[1];
  if (which === undefined) return null;
  const found = whichListed(listedReminders(view.filter((i) => i.section === Section.reminders)), which, today);
  if ("say" in found) return found;
  if (cancel !== null) return { tool: Tool.remove, input: { refs: found.numbers } };
  const when = change?.[2] ?? "";
  const fields = changeFromPhrase(when, today);
  if (fields === null) return { say: `Which day do you mean? I couldn't tell from "${when}".` };
  if (Object.keys(fields).length === 0) return { say: `What time should it be? I couldn't tell from "${when}".` };
  return { tool: Tool.change, input: { changes: found.numbers.map((ref) => ({ ref, when: whenOf(fields) })) } };
}

const WHICH_DAY = { say: "Which day do you mean? Say a day, like Saturday or 7 November." };

/** "slow day", "we're away this weekend", "back to normal" → schedule a day status, a question, or nothing. */
function modeCall(lower: string, today: string): Call[] | Ask {
  const modeMatch = /\b(slow|sick|lazy|rough|hard|quiet)\s+day\b/.exec(lower);
  const extend = /\b(extend|keep)\b.*\b(slow|sick)\s+day\b.*\b(tomorrow|weekend)\b|\b(slow|sick)\s+day\b.*\b(till|until|through)\s+(tomorrow|the weekend)\b/.exec(lower);
  // HOU-156: a later day ("this weekend", "on Friday", "from Saturday until Monday") sets the day status ahead for it.
  const DAY = "(this weekend|the weekend|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|\\d{1,2}(?:st|nd|rd|th)? (?:of )?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)";
  const untilDay = new RegExp(`\\b(?:until|till|through|to)\\s+${DAY}\\b`).exec(lower)?.[1] ?? null;
  const fromDay = new RegExp(`\\bfrom\\s+${DAY}\\b`).exec(lower)?.[1] ?? (/\b(until|till|through)\b/.test(lower) ? null : (new RegExp(`\\b${DAY}\\b`).exec(lower)?.[1] ?? null));
  const status = /\b(normal day|back to normal|cancel (the )?(slow|sick) day|not a slow day|not away)\b/.test(lower)
    ? ModeKind.normal
    : /\b(we're|we are|i'm|i am)\s+away\b|\baway (today|this weekend|until)\b/.test(lower)
      ? ModeKind.away
      : modeMatch === null
        ? null
        : modeMatch[1] === "sick"
          ? ModeKind.sick
          : ModeKind.slow;
  if (status === null) return [];
  const schedule = (when: Record<string, unknown>): Call[] => [{ tool: Tool.schedule, input: { kind: HandlerKind.dayStatus, when, attrs: { status } } }];
  if (extend !== null) return schedule({ until: ReminderDay.tomorrow });
  if (fromDay === null) return schedule({});
  // The days it covers, read as a real model would: the first day, and the last when it is more than one.
  const span = daysIn(fromDay, today);
  const last = span === null ? null : untilDay === null ? span.to : (daysIn(untilDay, span.from)?.to ?? null);
  if (span === null || last === null || last < span.from) return WHICH_DAY;
  return schedule({ on: span.from, ...(last === span.from ? {} : { until: last }) });
}

/**
 * RTN-1: the practice household's photos are PNGs that carry their words in a `tEXt` chunk keyed
 * "words" (practice/photo.ts makes them), so reading one is deterministic. A real model reads the image.
 */
function practicePhotoWords(bytes: Uint8Array): string | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  while (at + 8 <= bytes.length) {
    const length = view.getUint32(at);
    const type = new TextDecoder().decode(bytes.subarray(at + 4, at + 8));
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === "tEXt") {
      const nul = data.indexOf(0);
      if (nul > 0 && new TextDecoder().decode(data.subarray(0, nul)) === "words") return new TextDecoder().decode(data.subarray(nul + 1));
    }
    at += 12 + length;
  }
  return null;
}

/** The words in the photo a user message carries, if any. */
function photoWordsOf(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  for (const part of content) {
    if (typeof part !== "object" || part === null || !("type" in part) || part.type !== "file" || !("data" in part)) continue;
    const data: unknown = part.data;
    const inner: unknown = typeof data === "object" && data !== null && "data" in data ? data.data : data;
    const bytes = typeof inner === "string" ? Buffer.from(inner, "base64") : inner instanceof Uint8Array ? inner : null;
    if (bytes !== null) return practicePhotoWords(bytes) ?? "";
  }
  return null;
}

// RTN-1: asking for something regular to be scheduled ("schedule guitar three times a week", "twice a week", "every day").
const ROUTINE_ASK = /\b(?:schedule|routines?|(?:once|twice|\d+\s*x|\d+ times|(?:one|two|three|four|five|six|seven) times)\s+(?:a|per)\s+week|weekly|every (?:day|week|other day|weekday)|daily|on a weekly basis)\b/i;
const ROUTINE_LEAD = /^(?:please\s+|can you\s+|could you\s+)*(?:schedule|plan|fit|put|book)(?:\s+(?:in|these|this|them|those|that))*(?:\s+(?:for me|for us))?(?:\s+(?:on a weekly basis|weekly|every week|each week))?\s*[:,-]?\s*/i;

// RTN-1: answers to "Shall I save them, or is there anything to change?"
const ROUTINE_YES = /^(?:yes|yep|yeah|yup|sure|ok(?:ay)?|save(?: (?:it|them|those|that))?|go (?:for it|ahead)|looks (?:good|right)|sounds (?:good|right)|that'?s (?:right|good|it|fine|perfect)|perfect|great)\b/i;
const ROUTINE_NO = /^(?:no(?:pe)?|not these|not those|forget (?:it|them|that)|cancel(?: (?:it|them|that))?|don'?t (?:save|bother))\b/i;
const ROUTINE_CHANGE =
  /\b(?:make|change|set|call it|rename|name it|only|instead|not|no|doesn'?t|can'?t|can’t|cannot|busy|times a week|x (?:a|per) week|minutes?|mins?|hours?|hrs?|weekends?|evenings?|mornings?|weekdays?|daylight|dry|every ?day|daily|twice|once|any ?time|(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?(?:'?s)?)\b/i;

/** RTN-1: each routine's phrase, from the message or the photo's lines. */
function routinePhrases(text: string, photo: string | null): string[] {
  const lines = (photo ?? "")
    .split("\n")
    .map((l) => l.replace(/^\s*(?:[-•*]|\d+[.)])\s*/, "").trim())
    .filter((l) => l !== "");
  if (lines.length > 0) return lines;
  const rest = text.replace(ROUTINE_LEAD, "").trim();
  return rest
    .split(/\n|;|\.\s+/)
    .flatMap((piece) => {
      // "guitar three times a week and a bike ride twice a week": two routines when each half says how often.
      const halves = piece.split(/\s+and\s+/i);
      return halves.length > 1 && halves.every((h) => ROUTINE_ASK.test(h)) ? halves : [piece];
    })
    .map((p) => p.replace(/[.!]+$/, "").trim())
    .filter((p) => p !== "");
}

const NOTHING_WAITING = { say: "There's nothing waiting to be saved. Tell me what you'd like to do regularly and I'll schedule it." };

/** A routine waiting to save, as In view shows it ("Guitar practice: 3 times a week, 30 min"), by its number. */
type Waiting = { n: number; parts: RoutineParts };

function waitingIn(view: readonly Seen[]): Waiting[] {
  return view
    .filter((i) => i.section === Section.routines)
    .map((i) => {
      const m = /^([^:]+):\s*(.*)$/.exec(i.line);
      const parts = m === null ? null : readRoutine(m[2] ?? "", m[1] ?? "");
      return parts === null ? null : { n: i.n, parts };
    })
    .filter((w) => w !== null);
}

/** A routine's parts as `schedule` or `change` fields. */
function routineFields(parts: Partial<RoutineParts>): Record<string, unknown> {
  return {
    ...(parts.title === undefined ? {} : { what: parts.title }),
    ...(parts.timesPerWeek === undefined ? {} : { count: { times: parts.timesPerWeek, per: "week" } }),
    ...(parts.minutes === undefined ? {} : { minutes: parts.minutes }),
    ...(parts.conditions === undefined ? {} : { attrs: { conditions: parts.conditions } }),
  };
}

/**
 * RTN-1: with routines read back and waiting, "yes", "no" and a change are about them; a new "schedule …"
 * is a new ask. With nothing waiting, a yes or a change to "it" is answered that nothing is waiting.
 * Before reminders and captures, so "schedule guitar three times a week" is never a capture.
 */
function routineCall(view: readonly Seen[], text: string, photo: string | null): Call[] | Ask | null {
  if (photo === null) {
    const waiting = waitingIn(view);
    const answer = waiting.length === 0 ? nothingWaiting(text) : answerToWaiting(text, waiting);
    if (answer !== null) return answer;
  }
  // "change my daily reminder to 8" is about a reminder, not a routine.
  if (/^(?:please\s+)?(?:can you\s+)?remind\b|\breminders?\b/i.test(text) || (photo === null && !ROUTINE_ASK.test(text))) return null;
  // limit: routinesPerMessage
  const routines = routinePhrases(text, photo)
    .map((phrase) => readRoutine(phrase))
    .filter((r) => r !== null)
    .slice(0, Limits.routinesPerMessage.value);
  // One schedule call for each routine.
  return routines.length > 0 ? routines.map((r) => ({ tool: Tool.schedule, input: { kind: HandlerKind.routine, ...routineFields(r), when: r.days.length === 0 ? {} : { days: r.days } } })) : null;
}

function answerToWaiting(text: string, waiting: readonly Waiting[]): Call[] | Ask | null {
  if (/^(?:please\s+)?(?:can you\s+)?schedule\b/i.test(text)) return null;
  const refs = waiting.map((w) => w.n);
  // "yes, but evenings only" and "no weekends please" are changes: a yes or no is only one with nothing to change after it.
  const after = text.replace(ROUTINE_YES, "").replace(ROUTINE_NO, "");
  if (after !== text && ROUTINE_CHANGE.test(after)) return changes(text, waiting);
  if (ROUTINE_YES.test(text)) return [{ tool: Tool.confirm, input: { refs, answer: ConfirmAnswer.save } }];
  if (ROUTINE_NO.test(text)) return [{ tool: Tool.confirm, input: { refs, answer: ConfirmAnswer.drop } }];
  return ROUTINE_CHANGE.test(text) ? changes(text, waiting) : null;
}

/**
 * "Workout takes about 40 mins. MTB should be about 1.5hrs 2 x per week.": one change for each sentence
 * that is one, by the number of the routine it names. When it can't tell which, it asks.
 */
function changes(text: string, waiting: readonly Waiting[]): Call[] | Ask {
  const sentences = text.split(/(?<=[.!?])\s+/).filter((p) => ROUTINE_CHANGE.test(p));
  const parts = waiting.map((w) => w.parts);
  let unknown = 0;
  const entries = (sentences.length > 1 ? sentences : [text]).flatMap((sentence) => {
    const routine = whichRoutine(sentence, parts);
    const change = readChange(sentence, routine ?? { timesPerWeek: 1, conditions: [], days: [] });
    if (change === null) return [];
    if (routine === null) {
      unknown += 1;
      return [];
    }
    const n = waiting[parts.indexOf(routine)]?.n ?? 0;
    return [{ ref: n, ...routineFields(change), ...(change.days === undefined ? {} : { when: { days: change.days } }) }];
  });
  if (entries.length === 0 && unknown > 0) return { say: `Which one? ${orList(parts.map((p) => p.title))}.` };
  return entries.length === 0 ? [] : [{ tool: Tool.change, input: { changes: entries } }];
}

function nothingWaiting(text: string): Ask | null {
  return /^save (?:it|them|those|that)\b/i.test(text) || /^(?:make|change|call) it\b/i.test(text) ? NOTHING_WAITING : null;
}

/** A reminder set, changed or cancelled, a question about one, or null. */
function reminderIntent(prompt: string, text: string, view: readonly Seen[]): Call[] | Ask | null {
  // CAP-10: today, from the Time line ("Monday 2 November (2026-11-02), 14:00" or an ISO time).
  const today = todayOf(prompt);
  const call = reminderChangeCall(text, view, today) ?? remindCall(text, today, view);
  if (call === null) return null;
  return "say" in call ? call : [call];
}

const todayOf = (prompt: string) => /\b(\d{4}-\d{2}-\d{2})/.exec(field(prompt, "Time") ?? "")?.[1] ?? "";

/** PRO-2: "Hannah's doing Thursday": a booking for the contact by their number, a question, or null. */
function bookingCall(text: string, today: string, view: readonly Seen[]): Call[] | Ask | null {
  const sitter = /\b([A-Z][a-z]+)(?:'s| is)\s+(?:doing|babysitting|sitting|booked for|coming)\s+(?:on\s+)?(\w+day|tonight|tomorrow)\b/.exec(text);
  if (sitter?.[1] === undefined || sitter[2] === undefined) return null;
  const name = sitter[1];
  const contact = view.find((i) => i.section === Section.contacts && i.line.split(",")[0]?.trim().toLowerCase() === name.toLowerCase());
  if (contact === undefined) return { say: `I don't know a babysitter called ${name}. Tell me about them first.` };
  // PRO-2: never guess the day; a booking on the wrong day leaves the real night uncovered.
  const date = dayIn(sitter[2], today);
  if (date === null) return { say: `Which day is ${name} doing? I couldn't tell from "${sitter[2]}".` };
  return [{ tool: Tool.schedule, input: { kind: HandlerKind.booking, who: [contact.n], when: { on: date } } }];
}

const WEEKDAYS: Record<string, Weekday> = { mon: Weekday.mon, tue: Weekday.tue, wed: Weekday.wed, thu: Weekday.thu, fri: Weekday.fri, sat: Weekday.sat, sun: Weekday.sun };
const freeDaysIn = (text: string): Weekday[] => [...text.toLowerCase().matchAll(/\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*days?\b/g)].flatMap((m) => (m[1] === undefined || WEEKDAYS[m[1]] === undefined ? [] : [WEEKDAYS[m[1]] as Weekday]));

/** GT-22: "Hannah's a babysitter, she's free Tuesdays", "add Jess as a sitter", "Hannah's free Fridays now". */
function contactCall(text: string, view: readonly Seen[]): Call[] | null {
  const added = /^(?:add\s+)?([A-Z][a-z]+)(?:'s|\s+is|\s+as)\s+(?:a|our|my|the)\s+(?:new\s+)?(babysitter|sitter|neighbour|friend|cleaner|contact)\b/.exec(text.trim());
  const free = freeDaysIn(/\bfree\b(.*)$/i.exec(text)?.[1] ?? "");
  if (added?.[1] !== undefined) {
    const sitter = added[2] === "babysitter" || added[2] === "sitter";
    return [{ tool: Tool.add, input: { kind: HandlerKind.contact, items: [{ text: added[1], attrs: { role: sitter ? ContactRole.sitter : ContactRole.other, ...(free.length === 0 ? {} : { freeDays: free }) } }] } }];
  }
  const changed = /^([A-Z][a-z]+)(?:'s|\s+is)\s+free\b/.exec(text.trim());
  const contact = changed?.[1] === undefined ? undefined : view.find((i) => i.section === Section.contacts && i.line.split(",")[0]?.trim().toLowerCase() === changed[1]?.toLowerCase());
  if (contact === undefined || free.length === 0) return null;
  return [{ tool: Tool.change, input: { changes: [{ ref: contact.n, attrs: { freeDays: free } }] } }];
}

/** CAP-6: "add batteries to the shopping list": the list by its number In view, or a question. */
function listCall(text: string, view: readonly Seen[]): Call[] | Ask | null {
  const list = LIST_ADD.exec(text);
  // "we're out of…" or "add … to the shop/basket/order" still goes to the supermarket (AUT-1).
  if (list?.[1] === undefined || list[2] === undefined || /\b(shop|basket|order|ocado|supermarket)\b/i.test(list[2])) return null;
  const wanted = list[2].trim().toLowerCase().replace(/\s+list$/, "");
  const lists = view.filter((i) => i.section === Section.lists);
  const match = lists.find((l) => l.line.toLowerCase() === wanted) ?? lists.find((l) => l.line.toLowerCase().includes(wanted));
  if (match === undefined) return { say: `There's no ${list[2]} list. You can start one on the Lists screen.` };
  return [{ tool: Tool.add, input: { kind: HandlerKind.listItem, to: match.n, items: [{ text: list[1] }] } }];
}

/** MOM-6 / MOM-7 / CH-8: the thing on the screen (marked About): handed over, put off, done or not today. */
function cardCall(text: string, lower: string, view: readonly Seen[]): Call[] | Ask | null {
  const about = view.find((i) => i.about);
  const hand = /^(\w+)\s+can\s+do\s+(?:it|this|that)\b|\b(?:give|hand)\s+(?:it|this|that)(?:\s+over)?\s+to\s+(\w+)/i.exec(text);
  if (hand !== null) {
    if (about === undefined) return { say: "Tap the thing you mean first, then tell me who's doing it." };
    const name = (hand[1] ?? hand[2] ?? "").toLowerCase();
    const adults = adultsIn(view);
    const to = adults.find((a) => a.name.toLowerCase() === name && !a.you);
    if (to === undefined) return { say: `I can only hand things to ${orList(adults.filter((a) => !a.you).map((a) => a.name))}.` };
    return [{ tool: Tool.change, input: { changes: [{ ref: about.n, who: [to.n] }] } }];
  }
  if (/\b(move|push|put)\s+(this|it|that)\s+(to|off till|off until)\s+tomorrow\b|\btomorrow instead\b|\bdo (this|it|that) tomorrow\b/.test(lower)) {
    if (about === undefined) return { say: "Tap the thing you mean first." };
    return [{ tool: Tool.act, input: { ref: about.n, action: ActAction.snooze } }];
  }
  if (about !== undefined && /^(done|did it|finished|sorted|all done)\b/.test(lower)) return [{ tool: Tool.act, input: { ref: about.n, action: ActAction.done } }];
  if (about !== undefined && /^not (today|now)\b/.test(lower)) return [{ tool: Tool.act, input: { ref: about.n, action: ActAction.notToday } }];
  return null;
}

/** CAP-9 (PRV-3): an order confirmation email: a delivery's shop and day, and nothing else. */
function deliveryCall(text: string, today: string): Call[] | Ask {
  const order = readOrder(text, today);
  if (order === null) return { say: "" };
  return [{ tool: Tool.schedule, input: { kind: HandlerKind.delivery, when: { on: order.on, ...(order.window === null ? {} : { window: order.window }) }, attrs: { shop: order.shop, ...(order.needsSomeoneIn ? { needsSomeoneIn: true } : {}) } } }];
}

/** Message text → tool calls, or a question. Order matters: the most specific phrasing wins. */
function practiceIntent(prompt: string, photo: string | null = null): Call[] | Ask {
  const text = field(prompt, "Message") ?? "";
  const channel = field(prompt, "Channel");
  const view = inViewOf(prompt);
  const today = todayOf(prompt);
  const lower = text.toLowerCase();

  if (channel === "email") return deliveryCall(text, today);

  const mode = modeCall(lower, today);
  if ("say" in mode) return mode;
  const calls: Call[] = [...mode];
  if (/\b(one thing|what should i do|what do i do|what can i do|what now|what's next|whats next|if i do one|what should (?:i|we) prioriti[sz]e|focus on)\b/.test(lower)) calls.push({ tool: Tool.look, input: { view: ViewKind.oneThing } });
  if (calls.length > 0) return calls;

  const card = cardCall(text, lower, view);
  if (card !== null) return card;

  const routine = routineCall(view, text, photo);
  if (routine !== null) return routine;

  const reminder = reminderIntent(prompt, text, view);
  if (reminder !== null) return reminder;
  const booking = bookingCall(text, today, view);
  if (booking !== null) return booking;
  const contact = contactCall(text, view);
  if (contact !== null) return contact;

  // CAP-6: naming a list ("the shopping list", "the presents list") adds to that list in the app.
  const list = listCall(text, view);
  if (list !== null) return list;
  const shop = SHOP_ADD.exec(text) ?? SHOP_OUT.exec(text) ?? (JOB.test(text) ? null : SHOP_NEED.exec(text));
  if (shop?.[1] !== undefined) return [{ tool: Tool.add, input: { kind: HandlerKind.shop, items: splitItems(shop[1]).map((t) => ({ text: t })) } }];

  if (/\bwhat'?s (on )?today\b|\bwho'?s home\b|\bwhat'?s happening\b/.test(lower)) return [{ tool: Tool.look, input: { view: ViewKind.day } }];

  const cleaned = cleanCapture(text);
  return [{ tool: Tool.add, input: { kind: HandlerKind.backlog, items: [{ text: cleaned, tags: guessTags(cleaned) }] } }];
}

/** After tools run: say what they said, in one or two sentences. */
function wording(options: LanguageModelV4CallOptions): string {
  const says: string[] = [];
  const readBacks: string[] = [];
  for (const message of options.prompt) {
    if (message.role !== "tool") continue;
    for (const part of message.content) {
      if (part.type !== "tool-result") continue;
      const out = part.output;
      if (out.type !== "json" || typeof out.value !== "object" || out.value === null || !("say" in out.value) || typeof out.value.say !== "string") continue;
      // RTN-1: routines read back one call each are told back as one sentence, with one question.
      const data: unknown = "data" in out.value ? out.value.data : undefined;
      if (typeof data === "object" && data !== null && "readBack" in data && "routine" in data && typeof data.routine === "string" && typeof data.readBack === "string") readBacks.push(`${data.routine}, ${data.readBack}`);
      else says.push(out.value.say);
    }
  }
  if (readBacks.length > 0) says.unshift(`Here's what I understood: ${readBacks.join("; ")}. Shall I save ${readBacks.length === 1 ? "it" : "them"}, or is there anything to change?`);
  // Several changes: the closing question once, at the end.
  const last = says.at(-1) ?? "";
  const ending = /[^.!?]*\?$/.exec(last)?.[0].trim() ?? "";
  return says
    .map((say, i) => (i < says.length - 1 && ending !== "" ? say.replace(ending, "").trim() : say))
    .join(" ")
    .trim();
}

function decide(options: LanguageModelV4CallOptions): { content: LanguageModelV4Content[]; finishReason: LanguageModelV4FinishReason } {
  const last = options.prompt.at(-1);
  if (last?.role === "tool") return { content: [{ type: "text", text: wording(options) }], finishReason: { unified: "stop", raw: undefined } };
  const user = [...options.prompt].reverse().find((m) => m.role === "user");
  const prompt = user === undefined ? "" : textOf(user.content);
  // HOU-178: "Pencil it in" takes the first allowed gap, with no reason of its own (the rules give one).
  if (/^Pencil:/m.test(prompt)) return { content: [{ type: "text", text: "1" }], finishReason: { unified: "stop", raw: undefined } };
  if (/^Choose:/m.test(prompt)) {
    const first = /^- id=(\S+)/m.exec(prompt)?.[1] ?? "none";
    return { content: [{ type: "text", text: first }], finishReason: { unified: "stop", raw: undefined } };
  }
  const calls = practiceIntent(prompt, user === undefined ? null : photoWordsOf(user.content));
  if ("say" in calls) return { content: [{ type: "text", text: calls.say }], finishReason: { unified: "stop", raw: undefined } };
  return {
    content: calls.map((c, i) => ({ type: "tool-call" as const, toolCallId: `call-${i}`, toolName: c.tool, input: JSON.stringify(c.input) })),
    finishReason: { unified: "tool-calls", raw: undefined },
  };
}

/**
 * PLT-12: the practice model answers the practice household's keys as a provider would: "refused" with a
 * 401; "no credit" with a 400; "revoked" with a 401 once in use, though it passed when an adult tried it
 * (the key check is the only call that asks for so few tokens).
 */
function refuseBadKey(apiKey: string | null, options: LanguageModelV4CallOptions): void {
  const tried = options.maxOutputTokens === Limits.modelKeyCheckTokens.value;
  if (apiKey === Practice.modelKeys.refused || (apiKey === Practice.modelKeys.revoked && !tried)) {
    throw new APICallError({ message: "invalid x-api-key", url: "practice://model", requestBodyValues: {}, statusCode: 401, isRetryable: false });
  }
  if (apiKey === Practice.modelKeys.noCredit) {
    throw new APICallError({ message: "Your credit balance is too low to access the API.", url: "practice://model", requestBodyValues: {}, statusCode: 400, isRetryable: false });
  }
}

export function practiceModel(modelId: string, apiKey: string | null = null): LanguageModelV4 {
  return {
    specificationVersion: "v4",
    provider: "practice",
    modelId,
    supportedUrls: {},
    async doGenerate(options) {
      refuseBadKey(apiKey, options);
      const { content, finishReason } = decide(options);
      return { content, finishReason, usage: zeroUsage(40, 10), warnings: [] };
    },
    async doStream(options) {
      refuseBadKey(apiKey, options);
      const { content, finishReason } = decide(options);
      const parts: LanguageModelV4StreamPart[] = [{ type: "stream-start", warnings: [] }];
      for (const c of content) {
        if (c.type === "text") parts.push({ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: c.text }, { type: "text-end", id: "t" });
        else if (c.type === "tool-call") parts.push(c);
      }
      parts.push({ type: "finish", finishReason, usage: zeroUsage(40, 10) });
      return {
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          start(controller) {
            for (const p of parts) controller.enqueue(p);
            controller.close();
          },
        }),
      };
    },
  };
}

/**
 * HOU-156: whether a message's tool calls set the day status for a later day: there is a day-status
 * schedule call and each one names a day in `when.on`. The routing phrases' `ahead` is checked with this,
 * by the practice model's test and by scripts/route-check.ts against a real model.
 */
export function setsModeAhead(calls: readonly { tool: string; input: unknown }[]): boolean {
  const modes = calls.filter((c) => c.tool === Tool.schedule && typeof c.input === "object" && c.input !== null && "kind" in c.input && c.input.kind === HandlerKind.dayStatus);
  return modes.length > 0 && modes.every((c) => typeof c.input === "object" && c.input !== null && "when" in c.input && typeof c.input.when === "object" && c.input.when !== null && "on" in c.input.when && typeof c.input.when.on === "string");
}
