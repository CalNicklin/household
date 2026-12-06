import { z } from "zod";
import { zLocalTime } from "./domain.ts";
import { ActionKind, zBacklogTag, zContactRole, zMeridiem, zModeKind, zPartOfDay, zReminderDay, zRoutineCondition, zWeekday } from "./enums.ts";
import { Limits } from "./limits.ts";

type ValueOf<T> = T[keyof T];

/**
 * GT-2..GT-11: the agent's seven generic tools. The model reads someone's words into these typed fields;
 * code checks them, fills in what wasn't said and says so, enforces permissions, places and words things.
 * A new kind of thing is a registered handler: the tools' `kind` and `view` enums are built from them.
 */

/** GT-13: what the handlers are about. Each registers under one of these. */
export const HandlerKind = {
  reminder: "reminder",
  dayStatus: "day-status",
  routine: "routine",
  booking: "booking",
  delivery: "delivery",
  backlog: "backlog",
  shop: "shop",
  listItem: "list-item",
  contact: "contact",
  /** A thing on the screen: a backlog pick, an event, a suggestion (MOM-6/7, CH-8). */
  card: "card",
  /** In view only: a person, so `who` can name them. */
  adult: "adult",
  /** In view only: a shared list, so `add` can name it in `to`. */
  list: "list",
} as const;
export type HandlerKind = ValueOf<typeof HandlerKind>;

/** GT-7: what `look` can show. */
export const ViewKind = { oneThing: "one-thing", day: "day" } as const;
export type ViewKind = ValueOf<typeof ViewKind>;

/** GT-7: what `act` does to a thing: the card's own buttons, as said. */
export const ActAction = { done: ActionKind.done, notToday: ActionKind.notToday, snooze: ActionKind.snooze, accept: ActionKind.accept } as const;
export type ActAction = ValueOf<typeof ActAction>;
export const zActAction = z.enum(ActAction);

/** GT-17: the person's answer to things read back and waiting. */
export const ConfirmAnswer = { save: "save", drop: "drop" } as const;
export type ConfirmAnswer = ValueOf<typeof ConfirmAnswer>;
export const zConfirmAnswer = z.enum(ConfirmAnswer);

/** GT-11: each thing a tool call did, by its In-view number when it had one. */
export const zDone = z.object({ ref: z.number().int().nullable(), kind: z.string(), what: z.string() });
export type Done = z.infer<typeof zDone>;

const CRON_FIELDS: readonly { name: string; min: number; max: number }[] = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day of week", min: 0, max: 7 },
];
const CRON_NAMES = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|sun|mon|tue|wed|thu|fri|sat)$/i;

function cronFieldProblem(part: string, field: { name: string; min: number; max: number }, index: number): string | null {
  if (index < 2 && part.includes("*")) return `cron's ${field.name} can't be "*": give a time, or leave cron out.`;
  for (const item of part.split(",")) {
    const [range = "", step] = item.split("/");
    if (step !== undefined && !/^\d+$/.test(step)) return `cron's ${field.name} step "${step}" isn't a number.`;
    if (range === "*") continue;
    for (const end of range.split("-")) {
      if (CRON_NAMES.test(end) && index >= 3) continue;
      if (!/^\d+$/.test(end)) return `cron's ${field.name} "${end}" isn't a number in ${field.min}-${field.max}.`;
      const n = Number(end);
      if (n < field.min || n > field.max) return `cron's ${field.name} ${n} isn't in ${field.min}-${field.max}.`;
    }
  }
  return null;
}

/**
 * GT-2: what is wrong with a cron, in words that say what to send instead, or null for a standard
 * five-field cron at a fixed time. `*` in the minute or hour is refused; so are seconds or a sixth field,
 * `@` macros and `L`, `W`, `#` and `?`.
 */
export function cronProblem(cron: string): string | null {
  const text = cron.trim();
  if (text.startsWith("@")) return `"${text}" is a macro: send five fields (minute hour day-of-month month day-of-week), like "0 7 * * 1".`;
  if (/[LW#?]/i.test(text.replace(/\b(jul|wed|apr|aug|nov|sat|tue|thu|jun|jan|mar|may|sep|oct|dec|sun|mon|fri|feb)\b/gi, ""))) return "L, W, # and ? aren't standard cron: name the days of the week or month instead.";
  const parts = text.split(/\s+/);
  if (parts.length !== CRON_FIELDS.length) return `A cron has exactly five fields (minute hour day-of-month month day-of-week), like "0 7 * * 1"; this has ${parts.length}.`;
  for (const [i, field] of CRON_FIELDS.entries()) {
    const problem = cronFieldProblem(parts[i] ?? "", field, i);
    if (problem !== null) return problem;
  }
  return null;
}

/** GT-2: a standard five-field cron, for something that repeats at a fixed time. */
export const zCron = z
  .string()
  .max(100)
  .superRefine((cron, ctx) => {
    const problem = cronProblem(cron);
    if (problem !== null) ctx.addIssue({ code: "custom", message: problem });
  })
  .describe("Only for something that repeats at a fixed time: a standard five-field cron (minute hour day-of-month month day-of-week) in the house's time: '0 7 * * 1' every Monday at 7:00, '30 19 * * 1-5' weekdays at 19:30. Never for a one-off.");

/** A day as the model read it: today, tomorrow, a weekday (the next one, today included), or a date. */
const zDay = z.union([zReminderDay, zWeekday, z.iso.date()]);

/** GT-2: when, as the model read it from someone's words. Only what they said; code fills in the rest and says what it assumed. */
export const zWhen = z
  .object({
    on: zDay.optional().describe("The first or only day they said: 'today' (also for 'tonight', 'later'), 'tomorrow', a weekday ('wed' for 'Wednesday': the next one, today included), or a date as YYYY-MM-DD. Leave out for today."),
    at: z
      .object({
        hour: z.number().int().min(0).max(23).describe("The hour as they said it: 8 for 'at 8' or '8pm', 19 for '19:15', 7 for '730'."),
        minute: z.number().int().min(0).max(59).optional().describe("Minutes past the hour: 30 for '7:30' or '730'. Leave out for 'at 8'."),
        meridiem: zMeridiem.optional().describe("am or pm, only if they said it. Leave out for 'at 8': the house works out which 8 o'clock."),
      })
      .optional()
      .describe("A clock time, only if they said one."),
    part: zPartOfDay.optional().describe("The part of the day they said, with no clock time: 'morning', 'midday', 'afternoon', 'evening', 'tonight'."),
    inMinutes: z
      .number()
      .int()
      .min(1)
      .max(7 * 24 * 60)
      .optional()
      .describe("For 'in an hour' (60), 'in 20 minutes' (20): minutes from now."),
    window: z.object({ from: zLocalTime, to: zLocalTime }).optional().describe("A span of the day, as HH:MM: a delivery 'between 8am and 1pm' is { from: '08:00', to: '13:00' }."),
    until: z.union([z.literal(zReminderDay.enum.tomorrow), zWeekday, z.iso.date()]).optional().describe("The last day, for more than one day ('until Monday', 'this weekend' is on 'sat' until 'sun'), or 'tomorrow' for 'until tomorrow'."),
    days: z.array(zWeekday).max(7).optional().describe("The days of the week it may go on, when they said ('weekends' is sat and sun; 'not Tuesdays' is every other day)."),
    cron: zCron.optional(),
    noTime: z.literal(true).optional().describe("Only in a change: 'later', 'any time', 'no time': it stays on its day with no time."),
  })
  .describe("When, from their words. Give only what they said.");
export type When = z.infer<typeof zWhen>;

/** GT-8: a thing in the prompt's In view list, by its number. */
// limit: inView
export const zRef = z.number().int().min(1).max(Limits.inView.value).describe("The thing's number in 'In view'.");
/** GT-5: who: 'me' (the person asking), 'us' (every adult), or people by their number in In view. */
// limit: inView
export const zWho = z
  .array(z.union([z.literal("me"), z.literal("us"), zRef]))
  .min(1)
  .max(Limits.inView.value)
  .describe("Who: 'me', 'us' for every adult, or people by their number in In view (adults, or contacts such as a babysitter).");
export type Who = z.infer<typeof zWho>;

/** GT-7: how often, for things done a number of times a week (a routine). */
export const zCount = z.object({ times: z.number().int().min(1).max(7).describe("How many times: 'twice a week' = 2, 'every day' = 7."), per: z.literal("week") }).describe("How often, only if they said.");

/** GT-7: a short thing in someone's words. */
export const ToolText = { maxChars: 200 } as const;
const zText = z.string().trim().min(1).max(ToolText.maxChars);

/** GT-7: a day status's own field. */
export const zDayStatusAttrs = z.object({ status: zModeKind.describe("slow, sick, away or normal ('back to normal', 'not away after all').") });
/** GT-7: a routine's own field. */
export const zRoutineAttrs = z.object({ conditions: z.array(zRoutineCondition).max(6).optional().describe("Only when they said: daylight, dry ('when it's dry'), mornings, evenings, weekdays, weekends.") });
/** GT-7: a delivery's own fields. */
export const zDeliveryAttrs = z.object({
  shop: z.string().trim().min(1).max(60).describe("The shop's name: 'Screwfix', 'Ocado'."),
  needsSomeoneIn: z.boolean().optional().describe("true when someone must be in to take it (to sign for it, or a supermarket delivery)."),
});

/** GT-20 / GT-22: a contact's own fields: their role, and what that role keeps. */
export const zContactAttrs = z.object({
  role: zContactRole.optional().describe("sitter for a babysitter; other for anyone else. Only when they said what the person is."),
  freeDays: z.array(zWeekday).max(7).optional().describe("A sitter's usual free weekdays, only when they said: 'free Tuesdays and Fridays' = ['tue', 'fri']."),
});

/**
 * CAP-2 / CAP-3 / HOU-178: a backlog item's own fields: the tags for what it needs, and the moment it is
 * needed by when its words say one. The model reads both from the words; code never parses the text.
 */
export const zBacklogAttrs = z.object({
  tags: z
    .array(zBacklogTag)
    .min(1)
    .max(6)
    .describe("What it needs, from the list: always one of quick (minutes), short (an hour or so) or half-day; then daylight, dry, both-home, no-kids, phone-call, trip-out or office-hours where they apply."),
  neededBy: zWhen
    .pick({ on: true, at: true, part: true })
    .optional()
    .describe(
      "Only when its words say when it's needed by: the last day it can still be done on, and a time on that day if they said one. 'by Friday' is { on: 'fri' }; 'by Friday lunchtime' is { on: 'fri', part: 'midday' }; 'before the 12th' is the 11th; 'ahead of the weekend' is { on: 'fri' }. Leave out for 'next Friday' or a day you can't be sure of.",
    ),
});

// limit: inView
const items = (attrs: z.ZodType) =>
  z
    .array(z.object({ text: zText.describe("The thing, in their words."), attrs: attrs.optional() }))
    .min(1)
    .max(Limits.inView.value);

/**
 * GT-7: the seven tools' inputs, with `kind` and `view` as the enums of the handlers registered for
 * each capability, and `attrs` as the union of those handlers' own schemas (each checked by its handler).
 */
const kind = (list: readonly string[]) => {
  const [first, ...rest] = list;
  if (first === undefined) throw new Error("a tool needs at least one kind");
  return z.enum([first, ...rest]);
};

export function toolInputs(kinds: { add: readonly string[]; schedule: readonly string[]; view: readonly string[] }, attrs: z.ZodType) {
  const change = z.object({
    ref: zRef,
    what: zText.optional().describe("Its new name, only if they renamed it."),
    when: zWhen.optional(),
    who: zWho.optional().describe("Who it goes to now: handing a thing to another adult ('Tom can do it') is who: [Tom's number]."),
    count: zCount.optional(),
    minutes: z.number().int().min(1).max(24 * 60).optional().describe("How long, in minutes."),
    attrs: attrs.optional(),
  });
  return {
    add: z.object({ kind: kind(kinds.add), to: zRef.optional().describe("For a list item: the list's number in In view."), items: items(attrs) }),
    schedule: z.object({
      kind: kind(kinds.schedule),
      what: zText.optional().describe("What it is, in their words: 'Call the dentist', 'Guitar practice'."),
      when: zWhen,
      who: zWho.optional(),
      count: zCount.optional(),
      minutes: z.number().int().min(1).max(24 * 60).optional().describe("How long each time, in minutes, only if they said."),
      attrs: attrs.optional(),
    }),
    // limit: inView
    change: z.object({ changes: z.array(change).min(1).max(Limits.inView.value) }),
    // limit: inView
    remove: z.object({ refs: z.array(zRef).min(1).max(Limits.inView.value) }),
    act: z.object({ ref: zRef, action: zActAction.describe("done, not-today, snooze (move it to tomorrow) or accept.") }),
    look: z.object({ view: kind(kinds.view), when: zWhen.optional() }),
    // limit: inView
    confirm: z.object({ refs: z.array(zRef).min(1).max(Limits.inView.value), answer: zConfirmAnswer.describe("save when they said yes; drop when they said no.") }),
  };
}
export type ToolInputs = ReturnType<typeof toolInputs>;
export type AddInput = z.infer<ToolInputs["add"]>;
export type ScheduleInput = z.infer<ToolInputs["schedule"]>;
export type ChangeEntry = z.infer<ToolInputs["change"]>["changes"][number];
export type ActInput = z.infer<ToolInputs["act"]>;
export type LookInput = z.infer<ToolInputs["look"]>;
export type ConfirmInput = z.infer<ToolInputs["confirm"]>;
