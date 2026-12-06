/**
 * Records each domain exposes through its tRPC router (CODE-5). Routers take their
 * input and output types from here; the UI reads the same shapes.
 */
import { z } from "zod";
import {
  ContactRole,
  RoutineMinutes,
  RoutineTimesPerWeek,
  RoutineTitle,
  zActionKind,
  zBacklogStatus,
  zBacklogTag,
  zChannel,
  zDayPart,
  zDeliveryChannel,
  zJobStatus,
  zLearningEventKind,
  zListItemSource,
  zModeKind,
  zModelProvider,
  zNurseryEventKind,
  zPersonRole,
  zQuestionTopic,
  zReminderStatus,
  zRhythmSource,
  zRoutineCondition,
  zRoutineSessionStatus,
  zRoutineStatus,
  zRuleKind,
  zShoppingStatus,
  zTimerKind,
  zUrgency,
  zWeekday,
  zWellbeingFactor,
} from "./enums.ts";
import { zIsoDateTime, zLocalDate } from "./message.ts";

// ── household ────────────────────────────────────────────────────────────────

/** PRV-4: a child is a first name and nursery days, nothing else. */
export const zPerson = z.object({
  id: z.string(),
  name: z.string(),
  role: zPersonRole,
  nurseryDays: z.array(zWeekday),
});
export type Person = z.infer<typeof zPerson>;

/** GT-20: what we keep about a contact depends on their role. A sitter has the days they are usually free (PRO-1, LRN-4). */
export const zSitterMetadata = z.strictObject({ freeDays: z.array(zWeekday).describe("The weekdays they are usually free, e.g. ['tue', 'fri']; empty when nobody has said.") });
/** GT-20: nothing is kept about another contact yet beyond their name. */
export const zOtherContactMetadata = z.strictObject({});
/** GT-20: a role and its own metadata, checked together. */
export const zContactRoleMetadata = z.discriminatedUnion("role", [
  z.object({ role: z.literal(ContactRole.sitter), metadata: zSitterMetadata }),
  z.object({ role: z.literal(ContactRole.other), metadata: zOtherContactMetadata }),
]);
export type ContactRoleMetadata = z.infer<typeof zContactRoleMetadata>;
export type ContactMetadata = ContactRoleMetadata["metadata"];
/** GT-20: each role's metadata schema, for code that has a role and metadata apart (a change to one of them). */
export const zContactMetadataFor = { [ContactRole.sitter]: zSitterMetadata, [ContactRole.other]: zOtherContactMetadata } as const;
/** GT-20: someone outside the household we know by name. Their identities (how to reach them) are not part of it (PRV-8). */
export const zContact = z.discriminatedUnion("role", [
  z.object({ id: z.string(), name: z.string(), role: z.literal(ContactRole.sitter), metadata: zSitterMetadata }),
  z.object({ id: z.string(), name: z.string(), role: z.literal(ContactRole.other), metadata: zOtherContactMetadata }),
]);
export type Contact = z.infer<typeof zContact>;
/** GT-21: a contact with the sitter role, as the babysitter rule (PRO-1) and LRN-4 read them. */
export type Sitter = Extract<Contact, { role: typeof ContactRole.sitter }>;

export const zRouting = z.record(zUrgency, zDeliveryChannel);
export type Routing = z.infer<typeof zRouting>;

export const zPersonSettings = z.object({
  person: z.string(),
  dailyMessageBudget: z.number().int().min(0),
  quietStartHour: z.number().int().min(0).max(23),
  quietEndHour: z.number().int().min(0).max(23),
  routing: zRouting,
  wellbeingEnabled: z.boolean(),
  healthInScore: z.boolean(),
});
export type PersonSettings = z.infer<typeof zPersonSettings>;

/** PLT-12: when the AI provider key set in the app was last changed, and by whom (a person's id). */
export const zModelKeyStatus = z.object({ last4: z.string(), changedAt: zIsoDateTime, changedBy: z.string() });
export type ModelKeyStatus = z.infer<typeof zModelKeyStatus>;

export const zHouseholdSettings = z.object({
  household: z.string(),
  name: z.string(),
  timezone: z.string(),
  retainMessages: z.boolean(),
  latitude: z.number(),
  longitude: z.number(),
  healthOwner: z.string().nullable(),
});
export type HouseholdSettings = z.infer<typeof zHouseholdSettings>;

export const zMode = z.object({
  id: z.string(),
  mode: zModeKind,
  setBy: z.string(),
  setAt: zIsoDateTime,
  /** HOU-156: when it takes effect: when it was set, or the start of a later day it was set ahead for. */
  startsAt: zIsoDateTime,
  /** MOM-4: ends at midnight unless extended. */
  endsAt: zIsoDateTime,
});
export type Mode = z.infer<typeof zMode>;

export const zBinsRule = z.object({
  kind: z.literal("bins"),
  collectionDay: zWeekday,
  /** Bins alternate by ISO week parity: `even` weeks and `odd` weeks. */
  evenWeeks: z.array(z.string()),
  oddWeeks: z.array(z.string()),
});
export const zChoreRule = z.object({
  kind: z.literal("chore"),
  title: z.string(),
  everyDays: z.number().int().min(1),
  anchorDate: zLocalDate,
});
export const zRuleSpec = z.discriminatedUnion("kind", [zBinsRule, zChoreRule]);
export type RuleSpec = z.infer<typeof zRuleSpec>;

export const zRule = z.object({
  id: z.string(),
  kind: zRuleKind,
  spec: zRuleSpec,
  createdBy: z.string(),
  createdAt: zIsoDateTime,
});
export type Rule = z.infer<typeof zRule>;

export const zNurseryTerm = z.object({ id: z.string(), start: zLocalDate, end: zLocalDate });
export type NurseryTerm = z.infer<typeof zNurseryTerm>;

export const zNurseryEvent = z.object({
  id: z.string(),
  kind: zNurseryEventKind,
  date: zLocalDate,
  title: z.string(),
  /** Who is covering childcare that day, if anyone. */
  coveredBy: z.string().nullable(),
});
export type NurseryEvent = z.infer<typeof zNurseryEvent>;

/** GT-20, PRO-2: a contact booked for a day ("Hannah's doing Thursday"). `contact` is their name. */
export const zBooking = z.object({ id: z.string(), contactId: z.string(), contact: z.string(), date: zLocalDate, recordedBy: z.string() });
export type Booking = z.infer<typeof zBooking>;

export const zWellbeingIdea = z.object({ id: z.string(), text: z.string(), createdBy: z.string() });
export type WellbeingIdea = z.infer<typeof zWellbeingIdea>;

// ── calendar ─────────────────────────────────────────────────────────────────

export const zCalendarEvent = z.object({
  id: z.string(),
  externalId: z.string(),
  title: z.string(),
  start: zIsoDateTime,
  end: zIsoDateTime,
  allDay: z.boolean(),
  /** Household people attending. */
  attendees: z.array(z.string()),
  /** People this event takes out of the house. */
  away: z.array(z.string()),
  /** Work commitment (for WB-1). */
  work: z.boolean(),
  /** Someone has the kids alone during this event (for WB-1). */
  soloWithKids: z.string().nullable(),
  /**
   * HOME-1: whose calendars it is on: `shared` (CalendarOwnerKind) first, then person IDs in
   * alphabetical order. An event on several calendars is one event with every owner here.
   */
  calendars: z.array(z.string()),
});
export type CalendarEvent = z.infer<typeof zCalendarEvent>;

/**
 * HOME-1: one Google calendar the house reads, and whose it is: a person ID, or `shared`
 * (CalendarOwnerKind.shared).
 */
export const zHouseCalendar = z.object({ calendarId: z.string().min(1), owner: z.string().min(1) });
export type HouseCalendar = z.infer<typeof zHouseCalendar>;

/**
 * HOME-1: one calendar's copy of an event, as the house stores it. Copies of the same event on several
 * calendars share `uid` (Google's iCalUID plus the recurrence instance) and are read back as one
 * CalendarEvent with every owner on it.
 */
export const zCalendarCopy = zCalendarEvent.omit({ id: true, calendars: true }).extend({
  /** Unique per copy: `<calendarId>/<Google event id>`. */
  externalId: z.string(),
  calendarId: z.string(),
  owner: z.string(),
  /** The same event on another calendar has the same uid; null when Google gave none. */
  uid: z.string().nullable(),
  /** Only free/busy is visible: no title, no attendees, just that the owner is busy. */
  busy: z.boolean(),
});
export type CalendarCopy = z.infer<typeof zCalendarCopy>;

/**
 * CH-6: a Google push-notification channel the house has open on one of its calendars. A channel is
 * a subscription, not an event; opening one changes nothing in the calendar (PRV-1).
 */
export const zCalendarWatch = z.object({
  channelId: z.string(),
  /** The Google calendar the channel watches (one channel per calendar the house reads). */
  calendarId: z.string(),
  resourceId: z.string(),
  /** Where Google sends the notifications: `${PUBLIC_URL}/webhooks/calendar`. */
  address: z.string(),
  /** When Google stops the channel unless it is renewed. */
  expiresAt: zIsoDateTime,
  openedAt: zIsoDateTime,
  /** When the house closed it (replaced, or its calendar is no longer read); null while in use. */
  closedAt: zIsoDateTime.nullable(),
});
export type CalendarWatch = z.infer<typeof zCalendarWatch>;

// ── backlog ──────────────────────────────────────────────────────────────────

export const zBacklogItem = z.object({
  id: z.string(),
  text: z.string(),
  tags: z.array(zBacklogTag),
  /** Tags a person confirmed or corrected; the rest are the app's guesses (CAP-3). */
  confirmedTags: z.boolean(),
  /**
   * HOU-178 (CAP-2): the moment it is too late, when its words said one ("by Friday lunchtime"), as the
   * model read them when it was added. Not a due date: never shown, never overdue, never a priority; it
   * only keeps suggestions and pencilling before it.
   */
  neededBy: zIsoDateTime.nullable(),
  status: zBacklogStatus,
  notNowCount: z.number().int(),
  createdBy: z.string(),
  createdVia: zChannel,
  createdAt: zIsoDateTime,
});
export type BacklogItem = z.infer<typeof zBacklogItem>;

/** "20:00": a local time of day. */
export const zLocalTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/**
 * CAP-10: a reminder one of us asked for ("remind us to discuss Wise Owls tonight"). It is for the
 * people named, on a local date, at an optional local time; with no time it is for "later today".
 */
export const zReminder = z.object({
  id: z.string(),
  text: z.string(),
  /** Person ids it is for: the asker for "me", every adult for "us". */
  for: z.array(z.string()).min(1),
  date: zLocalDate,
  time: zLocalTime.nullable(),
  askedBy: z.string(),
  createdVia: zChannel,
  status: zReminderStatus,
  createdAt: zIsoDateTime,
  /**
   * GT-14: for a reminder that repeats, its standard five-field cron in the house's time; null for a
   * one-off. A repeating one's `date` and `time` are always its next occurrence.
   */
  cron: z.string().nullable(),
});
export type Reminder = z.infer<typeof zReminder>;

/** RTN-1: one of a person's routines: what it is, how many times a week, how long, and when it suits. */
export const zRoutineParts = z.object({
  title: z.string().trim().min(1).max(RoutineTitle.maxChars),
  timesPerWeek: z.number().int().min(RoutineTimesPerWeek.min).max(RoutineTimesPerWeek.max),
  minutes: z.number().int().min(RoutineMinutes.min).max(RoutineMinutes.max),
  conditions: z.array(zRoutineCondition).max(zRoutineCondition.options.length),
  /** The days of the week it may go on ("not Tuesdays or Thursdays"); empty is any day. */
  days: z.array(zWeekday).max(zWeekday.options.length),
});
export type RoutineParts = z.infer<typeof zRoutineParts>;

export const zRoutine = zRoutineParts.extend({
  id: z.string(),
  /** The person whose routine it is: whoever asked for it. */
  owner: z.string(),
  status: zRoutineStatus,
  createdVia: zChannel,
  /** The message that asked for it; only a later one can save, change or drop it (RTN-1). */
  sourceMessage: z.string(),
  createdAt: zIsoDateTime,
});
export type Routine = z.infer<typeof zRoutine>;

/**
 * RTN-3: one of a routine's sessions in a week (`week` is its Monday). Placed ones have their time;
 * one with no room that week has none, and is said once: in the chat when the house placed the week
 * because its owner just saved the routine (`toldInChat`), otherwise on Today the day it was decided.
 */
export const zRoutineSession = z.object({
  id: z.string(),
  routine: z.string(),
  owner: z.string(),
  title: z.string(),
  week: zLocalDate,
  status: zRoutineSessionStatus,
  startsAt: zIsoDateTime.nullable(),
  endsAt: zIsoDateTime.nullable(),
  toldInChat: z.boolean(),
  decidedAt: zIsoDateTime,
  /** RTN-4: the event the house made for it on its owner's own calendar (`calendarId/eventId`), once made. */
  calendarEvent: z.string().nullable(),
});
export type RoutineSession = z.infer<typeof zRoutineSession>;

export const zBacklogView = z.object({
  soon: z.array(z.object({ item: zBacklogItem, slot: z.string() })),
  waiting: z.array(z.object({ item: zBacklogItem, waitingFor: z.string() })),
  justAdded: z.array(zBacklogItem),
  parked: z.array(zBacklogItem),
});
export type BacklogView = z.infer<typeof zBacklogView>;

// ── plans ────────────────────────────────────────────────────────────────────

export const zResponse = z.object({
  id: z.string(),
  ref: z.string(),
  action: zActionKind,
  person: z.string(),
  channel: zChannel,
  date: zLocalDate,
  value: z.string().nullable(),
  at: zIsoDateTime,
});
export type Response = z.infer<typeof zResponse>;

export const zHandOver = z.object({ id: z.string(), ref: z.string(), from: z.string(), to: z.string(), title: z.string(), at: zIsoDateTime });
export type HandOver = z.infer<typeof zHandOver>;

export const zOffer = z.object({ id: z.string(), itemId: z.string(), date: zLocalDate, person: z.string().nullable() });
export type Offer = z.infer<typeof zOffer>;

// ── parcels ──────────────────────────────────────────────────────────────────

/** PRV-3: the shop and the date, never the email. */
export const zArrival = z.object({
  id: z.string(),
  shop: z.string(),
  expectedDate: zLocalDate,
  window: z.string().nullable(),
  needsSomeoneIn: z.boolean(),
  person: z.string().nullable(),
  createdAt: zIsoDateTime,
});
export type Arrival = z.infer<typeof zArrival>;

// ── learning ─────────────────────────────────────────────────────────────────

/** LRN-1: every response with its context. */
export const zLearningEvent = z.object({
  id: z.string(),
  kind: zLearningEventKind,
  subject: z.string(),
  ref: z.string(),
  person: z.string(),
  date: zLocalDate,
  dayPart: zDayPart,
  weekday: zWeekday,
  hour: z.number().int(),
  weather: z.string(),
  dayMode: zModeKind,
  at: zIsoDateTime,
});
export type LearningEvent = z.infer<typeof zLearningEvent>;

export const zRhythm = z.object({
  id: z.string(),
  subject: z.string(),
  everyDays: z.number().int().min(1),
  usualWeekday: zWeekday.nullable(),
  source: zRhythmSource,
});
export type Rhythm = z.infer<typeof zRhythm>;

export const zQuestion = z.object({
  id: z.string(),
  topic: zQuestionTopic,
  subject: z.string(),
  text: z.string(),
  options: z.array(z.object({ label: z.string(), value: z.string() })),
  askedOn: zLocalDate,
  answer: z.string().nullable(),
});
export type Question = z.infer<typeof zQuestion>;

export const zLearnedSentence = z.object({ id: z.string(), kind: z.string(), text: z.string() });
export type LearnedSentence = z.infer<typeof zLearnedSentence>;

// ── wellbeing ────────────────────────────────────────────────────────────────

export const zWellbeingScore = z.object({
  person: z.string(),
  date: zLocalDate,
  score: z.number(),
  heavy: z.boolean(),
  freeHours: z.number(),
  factors: z.array(z.object({ factor: zWellbeingFactor, value: z.number(), points: z.number() })),
});
export type WellbeingScore = z.infer<typeof zWellbeingScore>;

// ── health (PRV-2, stored separately) ────────────────────────────────────────

export const zHealthEntry = z.object({ id: z.string(), date: zLocalDate, heavy: z.boolean(), createdAt: zIsoDateTime });
export type HealthEntry = z.infer<typeof zHealthEntry>;

// ── shopping ─────────────────────────────────────────────────────────────────

export const zProductOption = z.object({ sku: z.string(), name: z.string(), price: z.string() });
export type ProductOption = z.infer<typeof zProductOption>;

export const zShoppingRequest = z.object({
  id: z.string(),
  item: z.string(),
  person: z.string(),
  status: zShoppingStatus,
  chosen: zProductOption.nullable(),
  options: z.array(zProductOption),
  runId: z.string().nullable(),
  createdAt: zIsoDateTime,
});
export type ShoppingRequest = z.infer<typeof zShoppingRequest>;

export const zShoppingRun = z.object({
  id: z.string(),
  /** Null once a person has deleted the request (HOU-158); the run's log and screenshots stay (AUT-6). */
  requestId: z.string().nullable(),
  log: z.array(z.object({ at: zIsoDateTime, line: z.string() })),
  screenshots: z.array(z.string()),
  createdAt: zIsoDateTime,
});
export type ShoppingRun = z.infer<typeof zShoppingRun>;

// ── jobs ─────────────────────────────────────────────────────────────────────

/** One hour of a day's forecast, in the house's local time ("2026-11-02T14:00"). */
export const zHourlyForecast = z.object({ hour: z.string(), precipitationProbability: z.number(), temperatureC: z.number() });
export type HourlyForecast = z.infer<typeof zHourlyForecast>;
/** PLT-3 / HOU-170: the last good forecast for a date, kept so an outage can plan with it. */
export const zStoredForecast = z.object({ date: z.iso.date(), hours: z.array(zHourlyForecast), fetchedAt: zIsoDateTime });
export type StoredForecast = z.infer<typeof zStoredForecast>;

/** GT-19: one tool call on a job's record, with the kind of thing its handler is about. */
export const zToolCallRecord = z.object({ tool: z.string(), kind: z.string().optional(), input: z.unknown(), output: z.unknown() });

export const zJob = z.object({
  id: z.string(),
  messageId: z.string(),
  channel: zChannel,
  person: z.string().nullable(),
  intent: z.string(),
  status: zJobStatus,
  provider: zModelProvider,
  model: z.string(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  costMicros: z.number().int(),
  durationMs: z.number().int(),
  toolCalls: z.array(zToolCallRecord),
  error: z.string().nullable(),
  createdAt: zIsoDateTime,
});
export type Job = z.infer<typeof zJob>;

export const zJobTrace = z.object({
  job: zJob,
  steps: z.array(z.object({ name: z.string(), startedAt: zIsoDateTime.nullable(), completedAt: zIsoDateTime.nullable(), error: z.string().nullable(), childWorkflowId: z.string().nullable() })),
});
export type JobTrace = z.infer<typeof zJobTrace>;

export const zTimerRun = z.object({
  id: z.string(),
  timer: zTimerKind,
  scheduledFor: zIsoDateTime,
  firedAt: zIsoDateTime.nullable(),
  missed: z.boolean(),
});
export type TimerRun = z.infer<typeof zTimerRun>;

export const zSpendMonth = z.object({ month: z.string(), costMicros: z.number().int(), jobs: z.number().int(), inputTokens: z.number().int(), outputTokens: z.number().int() });
export type SpendMonth = z.infer<typeof zSpendMonth>;

export const zWeeklyReport = z.object({
  weekStart: zLocalDate,
  suggested: z.number().int(),
  accepted: z.number().int(),
  dismissed: z.number().int(),
  costMicros: z.number().int(),
});
export type WeeklyReport = z.infer<typeof zWeeklyReport>;

// ── lists ────────────────────────────────────────────────────────────────────

/** CAP-6: one item on a shared list. Ticked items stay on the list, struck through. */
export const zListItem = z.object({
  id: z.string(),
  listId: z.string(),
  text: z.string(),
  checked: z.boolean(),
  position: z.number().int(),
  /** The person who wrote it, or who said it to the house; null when it came over from Family Lists. */
  createdBy: z.string().nullable(),
  source: zListItemSource,
  createdAt: zIsoDateTime,
});
export type ListItem = z.infer<typeof zListItem>;

/** CAP-6: a shared list (shopping, presents, a packing list), with its items in order. */
export const zList = z.object({
  id: z.string(),
  name: z.string(),
  emoji: z.string(),
  position: z.number().int(),
  createdAt: zIsoDateTime,
  items: z.array(zListItem),
});
export type List = z.infer<typeof zList>;

/** CH-3: a Telegram user's numeric ID, as the house matches senders by it. */
export const zTelegramUserId = z.string().regex(/^[1-9]\d{0,15}$/, "a Telegram user ID is digits only, e.g. 123456789");

/**
 * PLT-8: the real house, described once on the server (`pnpm house:setup < house.json`). It holds no
 * secret: each adult's app password is generated on the server and printed once.
 */
export const zHouseSetup = z.object({
  name: z.string().min(1),
  timezone: z.string().min(1),
  latitude: z.number(),
  longitude: z.number(),
  adults: z.array(z.object({ id: z.string().regex(/^[a-z][a-z0-9-]*$/), name: z.string().min(1), email: z.email().optional(), telegram: zTelegramUserId.optional() })).min(1),
  children: z.array(z.object({ id: z.string().regex(/^[a-z][a-z0-9-]*$/), name: z.string().min(1), nurseryDays: z.array(zWeekday) })).default([]),
  /** PRV-2: the one adult whose health tracking may exist at all (her own yes); omitted, nobody's does. */
  healthOwner: z.string().optional(),
}).refine((h) => h.healthOwner === undefined || h.adults.some((a) => a.id === h.healthOwner), { message: "healthOwner must be one of the adults", path: ["healthOwner"] });
export type HouseSetup = z.infer<typeof zHouseSetup>;
