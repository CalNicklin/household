/**
 * Every enumerated value in the system. `as const` objects only (CODE-1):
 * schemas, routers and the UI import these, nothing spells a value twice.
 */
import { z } from "zod";

type ValueOf<T> = T[keyof T];

export const Domain = {
  household: "household",
  calendar: "calendar",
  backlog: "backlog",
  plans: "plans",
  parcels: "parcels",
  learning: "learning",
  wellbeing: "wellbeing",
  jobs: "jobs",
  health: "health",
  shopping: "shopping",
  lists: "lists",
} as const;
export type Domain = ValueOf<typeof Domain>;

export const Channel = {
  app: "app",
  telegram: "telegram",
  email: "email",
  mcp: "mcp",
  timer: "timer",
  webhook: "webhook",
  screen: "screen",
} as const;
export type Channel = ValueOf<typeof Channel>;
export const zChannel = z.enum(Channel);

/** Channels a notification can be delivered to (CH-7 routing table targets). */
export const DeliveryChannel = {
  telegram: Channel.telegram,
  screen: Channel.screen,
} as const;
export type DeliveryChannel = ValueOf<typeof DeliveryChannel>;
export const zDeliveryChannel = z.enum(DeliveryChannel);

/** CH-2: the kinds of Telegram update the Telegram adapter handles; the webhook asks Telegram for only these. */
export const TelegramUpdateType = {
  message: "message",
  callbackQuery: "callback_query",
} as const;
export type TelegramUpdateType = ValueOf<typeof TelegramUpdateType>;

/**
 * How much a notification needs to reach someone now. `urgent` is anything the verifications call a
 * message (bins tonight, a delivery today, a hand-over, a question): the routing table sends it to the
 * messenger by default. Everything else goes to the morning screen (CH-7).
 */
export const Urgency = {
  urgent: "urgent",
  normal: "normal",
  low: "low",
} as const;
export type Urgency = ValueOf<typeof Urgency>;
export const zUrgency = z.enum(Urgency);

export const UrgencyLabel: Record<Urgency, string> = {
  [Urgency.urgent]: "Urgent",
  [Urgency.normal]: "Normal",
  [Urgency.low]: "Low",
};

export const DeliveryChannelLabel: Record<DeliveryChannel, string> = {
  [DeliveryChannel.telegram]: "Message me",
  [DeliveryChannel.screen]: "Morning screen",
};

export const ActionKind = {
  done: "done",
  notToday: "not-today",
  snooze: "snooze",
  accept: "accept",
  handOver: "hand-over",
  notHelpful: "not-helpful",
  answer: "answer",
  /** HOU-174: a person's "Change time" on a reminder; `value` is the new time (HH:MM). */
  retime: "retime",
  /** HOU-174: a person's "Delete" on a reminder. */
  cancel: "cancel",
} as const;
export type ActionKind = ValueOf<typeof ActionKind>;
export const zActionKind = z.enum(ActionKind);

export const ActionLabel: Record<ActionKind, string> = {
  [ActionKind.done]: "Done",
  [ActionKind.notToday]: "Not today",
  [ActionKind.snooze]: "Snooze",
  [ActionKind.accept]: "Pencil it in",
  [ActionKind.handOver]: "Hand over",
  [ActionKind.notHelpful]: "Not helpful",
  [ActionKind.answer]: "Answer",
  [ActionKind.retime]: "Change time",
  [ActionKind.cancel]: "Delete",
};

export const BlockType = {
  context: "context",
  mode: "mode",
  event: "event",
  suggestion: "suggestion",
  alert: "alert",
  arrival: "arrival",
  backlogPick: "backlog-pick",
  /** CAP-10: a reminder someone asked for (grey, a fact, not a suggestion). */
  reminder: "reminder",
  composer: "composer",
} as const;
export type BlockType = ValueOf<typeof BlockType>;

export const Section = {
  header: "header",
  now: "now",
  later: "later",
  tomorrow: "tomorrow",
  /** A house with little in it yet: how to start (HOU-149). */
  start: "start",
  arriving: "arriving",
  fits: "fits",
  focus: "focus",
  footer: "footer",
} as const;
export type Section = ValueOf<typeof Section>;
export const zSection = z.enum(Section);

export const SectionLabel: Record<Section, string> = {
  [Section.header]: "",
  [Section.now]: "Now",
  [Section.later]: "Later today",
  [Section.tomorrow]: "Tomorrow",
  [Section.start]: "Getting started",
  [Section.arriving]: "Arriving",
  [Section.fits]: "Could fit this week",
  [Section.focus]: "",
  [Section.footer]: "",
};

/** Where the server places a section; the client maps placement to a generic slot. */
export const Placement = {
  header: "header",
  main: "main",
  aside: "aside",
  focus: "focus",
  footer: "footer",
} as const;
export type Placement = ValueOf<typeof Placement>;
export const zPlacement = z.enum(Placement);

export const Provenance = {
  calendar: "calendar",
  email: "email",
  rule: "rule",
  planner: "planner",
  /** CAP-10: one of us asked for it. */
  person: "person",
} as const;
export type Provenance = ValueOf<typeof Provenance>;
export const zProvenance = z.enum(Provenance);

export const ModeKind = {
  normal: "normal",
  slow: "slow",
  sick: "sick",
  away: "away",
} as const;
export type ModeKind = ValueOf<typeof ModeKind>;
export const zModeKind = z.enum(ModeKind);

export const ModeLabel: Record<ModeKind, string> = {
  [ModeKind.normal]: "Normal day",
  [ModeKind.slow]: "Slow day",
  [ModeKind.sick]: "Sick day",
  [ModeKind.away]: "Away",
};

/** CAP-2: the only attributes a backlog item can have. No due date, no priority. */
export const BacklogTag = {
  quick: "quick",
  short: "short",
  halfDay: "half-day",
  daylight: "daylight",
  dry: "dry",
  bothHome: "both-home",
  noKids: "no-kids",
  phoneCall: "phone-call",
  tripOut: "trip-out",
  officeHours: "office-hours",
} as const;
export type BacklogTag = ValueOf<typeof BacklogTag>;
export const zBacklogTag = z.enum(BacklogTag);

export const BacklogTagLabel: Record<BacklogTag, string> = {
  [BacklogTag.quick]: "15 min",
  [BacklogTag.short]: "About an hour",
  [BacklogTag.halfDay]: "Half a day",
  [BacklogTag.daylight]: "Needs daylight",
  [BacklogTag.dry]: "Dry weather",
  [BacklogTag.bothHome]: "Both of us home",
  [BacklogTag.noKids]: "No kids around",
  [BacklogTag.phoneCall]: "Needs a phone call",
  [BacklogTag.tripOut]: "A trip out",
  [BacklogTag.officeHours]: "Weekday 9–5",
};

/** Tags that describe how long a job takes; at most one applies. */
export const DurationTag = {
  quick: BacklogTag.quick,
  short: BacklogTag.short,
  halfDay: BacklogTag.halfDay,
} as const;
export type DurationTag = ValueOf<typeof DurationTag>;

export const DurationMinutes: Record<DurationTag, number> = {
  [DurationTag.quick]: 15,
  [DurationTag.short]: 60,
  [DurationTag.halfDay]: 240,
};

export const BacklogStatus = {
  active: "active",
  parked: "parked",
  done: "done",
} as const;
export type BacklogStatus = ValueOf<typeof BacklogStatus>;
export const zBacklogStatus = z.enum(BacklogStatus);

/** CAP-10: a reminder is open until someone taps Done; one with no time left open at the end of its day moves to the Backlog. */
export const ReminderStatus = {
  open: "open",
  done: "done",
  moved: "moved",
  /** HOU-174: cancelled because a person asked; never by the app on its own (PRV-1). */
  cancelled: "cancelled",
} as const;
export type ReminderStatus = ValueOf<typeof ReminderStatus>;
export const zReminderStatus = z.enum(ReminderStatus);

/**
 * RTN-1: something a person does regularly for themselves (guitar practice, a training plan, a bike
 * ride). A draft is what the house understood from their words or photo, shown to them before saving;
 * it becomes active only when they save it, and a draft they turn down is discarded.
 */
export const RoutineStatus = {
  draft: "draft",
  active: "active",
  discarded: "discarded",
} as const;
export type RoutineStatus = ValueOf<typeof RoutineStatus>;
export const zRoutineStatus = z.enum(RoutineStatus);

/** RTN-1: when a routine's sessions can happen. With none, any free time suits it. */
export const RoutineCondition = {
  daylight: "daylight",
  dry: "dry",
  mornings: "mornings",
  evenings: "evenings",
  weekdays: "weekdays",
  weekends: "weekends",
} as const;
export type RoutineCondition = ValueOf<typeof RoutineCondition>;
export const zRoutineCondition = z.enum(RoutineCondition);

export const RoutineConditionLabel: Record<RoutineCondition, string> = {
  [RoutineCondition.daylight]: "In daylight",
  [RoutineCondition.dry]: "Dry weather",
  [RoutineCondition.mornings]: "Mornings",
  [RoutineCondition.evenings]: "Evenings",
  [RoutineCondition.weekdays]: "Weekdays",
  [RoutineCondition.weekends]: "Weekends",
};

/** RTN-3: a routine's session for one week: placed in a free time, or with no room for it this week. */
export const RoutineSessionStatus = {
  placed: "placed",
  unplaced: "unplaced",
} as const;
export type RoutineSessionStatus = ValueOf<typeof RoutineSessionStatus>;
export const zRoutineSessionStatus = z.enum(RoutineSessionStatus);

/**
 * RTN-4 / PRV-1: how an event the house made on a Google calendar is marked, in the event's private
 * extended properties: `household: routine-session` and the session's id. Only events with this mark
 * are the house's own; it never changes or deletes any other.
 */
export const HouseEventMark = {
  key: "household",
  routineSession: "routine-session",
  sessionKey: "householdSession",
} as const;

/** RTN-1: the photo types the app sends and a model can read (the app re-encodes anything else as JPEG). */
export const PhotoMediaType = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
} as const;
export type PhotoMediaType = ValueOf<typeof PhotoMediaType>;
export const zPhotoMediaType = z.enum(PhotoMediaType);

/** RTN-1: a routine's name is a name, not a paragraph: what the chat reads back and lists. */
export const RoutineTitle = { maxChars: 60 } as const;
/** RTN-1: how often a routine can be asked for: once a week up to every day. */
/** RTN-1: a person's answer to the routines read back to them: keep them, or not. */
export const RoutineAnswer = { save: "save", discard: "discard" } as const;
export type RoutineAnswer = ValueOf<typeof RoutineAnswer>;
export const zRoutineAnswer = z.enum(RoutineAnswer);

/** CAP-10: a reminder's day as the model read it, when it isn't a weekday or a date. */
export const ReminderDay = { today: "today", tomorrow: "tomorrow" } as const;
export type ReminderDay = ValueOf<typeof ReminderDay>;
export const zReminderDay = z.enum(ReminderDay);
/** CAP-10: a part of the day said with no clock time ("tomorrow morning", "tonight"); rules give each its time. */
export const PartOfDay = { morning: "morning", midday: "midday", afternoon: "afternoon", evening: "evening", tonight: "tonight" } as const;
export type PartOfDay = ValueOf<typeof PartOfDay>;
export const zPartOfDay = z.enum(PartOfDay);
/** CAP-10: am or pm, when it was said with a clock time. */
export const Meridiem = { am: "am", pm: "pm" } as const;
export type Meridiem = ValueOf<typeof Meridiem>;
export const zMeridiem = z.enum(Meridiem);

export const RoutineTimesPerWeek = { min: 1, max: 7 } as const;
/** RTN-1: a session's length, in minutes, and the step it is rounded to. */
export const RoutineMinutes = { min: 15, max: 240, step: 15 } as const;

/** RTN-1: one tap on + or − moves a length to the next step of 15 minutes up or down ("20 min" → 30 or 15). */
export function stepRoutineMinutes(minutes: number, direction: 1 | -1): number {
  const step = RoutineMinutes.step;
  const next = direction === 1 ? Math.floor(minutes / step) * step + step : Math.ceil(minutes / step) * step - step;
  return Math.min(RoutineMinutes.max, Math.max(RoutineMinutes.min, next));
}

export const BacklogGroup = {
  soon: "soon",
  waiting: "waiting",
  justAdded: "just-added",
  parked: "parked",
} as const;
export type BacklogGroup = ValueOf<typeof BacklogGroup>;

export const BacklogGroupLabel: Record<BacklogGroup, string> = {
  [BacklogGroup.soon]: "Could go soon",
  [BacklogGroup.waiting]: "Waiting for the right moment",
  [BacklogGroup.justAdded]: "Just added",
  [BacklogGroup.parked]: "Parked",
};

export const PersonRole = {
  adult: "adult",
  child: "child",
} as const;
export type PersonRole = ValueOf<typeof PersonRole>;
export const zPersonRole = z.enum(PersonRole);

/** GT-20: what a contact (someone outside the household) is to us. Only a sitter may ever be messaged (PRV-8). */
export const ContactRole = {
  sitter: "sitter",
  other: "other",
} as const;
export type ContactRole = ValueOf<typeof ContactRole>;
export const zContactRole = z.enum(ContactRole);

export const Weekday = {
  mon: "mon",
  tue: "tue",
  wed: "wed",
  thu: "thu",
  fri: "fri",
  sat: "sat",
  sun: "sun",
} as const;
export type Weekday = ValueOf<typeof Weekday>;
export const zWeekday = z.enum(Weekday);
export const WeekdayOrder: readonly Weekday[] = [
  Weekday.mon,
  Weekday.tue,
  Weekday.wed,
  Weekday.thu,
  Weekday.fri,
  Weekday.sat,
  Weekday.sun,
];
export const WeekdayLabel: Record<Weekday, string> = {
  [Weekday.mon]: "Monday",
  [Weekday.tue]: "Tuesday",
  [Weekday.wed]: "Wednesday",
  [Weekday.thu]: "Thursday",
  [Weekday.fri]: "Friday",
  [Weekday.sat]: "Saturday",
  [Weekday.sun]: "Sunday",
};

export const RuleKind = {
  bins: "bins",
  chore: "chore",
} as const;
export type RuleKind = ValueOf<typeof RuleKind>;
export const zRuleKind = z.enum(RuleKind);

export const NurseryEventKind = {
  termStart: "term-start",
  termEnd: "term-end",
  closure: "closure",
  inset: "inset",
  party: "party",
} as const;
export type NurseryEventKind = ValueOf<typeof NurseryEventKind>;
export const zNurseryEventKind = z.enum(NurseryEventKind);

export const NurseryEventLabel: Record<NurseryEventKind, string> = {
  [NurseryEventKind.termStart]: "Nursery term starts",
  [NurseryEventKind.termEnd]: "Nursery term ends",
  [NurseryEventKind.closure]: "Nursery closed",
  [NurseryEventKind.inset]: "Nursery inset day",
  [NurseryEventKind.party]: "Nursery party",
};

export const ActorKind = {
  person: "person",
  agent: "agent",
  system: "system",
} as const;
export type ActorKind = ValueOf<typeof ActorKind>;

export const JobStatus = {
  pending: "pending",
  running: "running",
  succeeded: "succeeded",
  failed: "failed",
} as const;
export type JobStatus = ValueOf<typeof JobStatus>;
export const zJobStatus = z.enum(JobStatus);

/**
 * HOU-159: where one of today's exchanges with the house stands. `quiet` is a message the house
 * handled without a reply (nothing to say back); `failed` is one whose job failed, so no reply is coming.
 */
export const ExchangeState = {
  waiting: "waiting",
  answered: "answered",
  quiet: "quiet",
  failed: "failed",
} as const;
export type ExchangeState = ValueOf<typeof ExchangeState>;
export const zExchangeState = z.enum(ExchangeState);

export const NotificationStatus = {
  queued: "queued",
  sent: "sent",
  deferred: "deferred",
  onScreen: "on-screen",
  dismissed: "dismissed",
  done: "done",
} as const;
export type NotificationStatus = ValueOf<typeof NotificationStatus>;
export const zNotificationStatus = z.enum(NotificationStatus);

export const TimerKind = {
  morningPlan: "morning-plan",
  hourlyRefresh: "hourly-refresh",
  bins: "bins-7pm",
  weekly: "weekly-report",
  retention: "retention-purge",
  deliveries: "delivery-morning",
  basketSummary: "basket-summary",
  /** CAP-10: a quarter-hourly look for reminders that are due (the hourly refresh looks on the hour). */
  reminders: "reminders",
  /** HOU-149: today has no plan when someone looks (a new house, a missed timer); plan it now. Not on a schedule. */
  catchUpPlan: "catch-up-plan",
} as const;
export type TimerKind = ValueOf<typeof TimerKind>;
export const zTimerKind = z.enum(TimerKind);

export const AttachmentKind = {
  ref: "ref",
  audio: "audio",
  image: "image",
  email: "email",
  calendarChange: "calendar-change",
  timer: "timer",
} as const;
export type AttachmentKind = ValueOf<typeof AttachmentKind>;

export const ShoppingStatus = {
  queued: "queued",
  added: "added",
  needsChoice: "needs-choice",
  failed: "failed",
  /** No shopping helper is connected: the request is kept, and nothing was looked for (HOU-148). */
  saved: "saved",
  /** A person dismissed it from the Shop screen; it is kept but no longer shown. */
  dismissed: "dismissed",
} as const;
export type ShoppingStatus = ValueOf<typeof ShoppingStatus>;
export const zShoppingStatus = z.enum(ShoppingStatus);

/**
 * HOU-158: the shopping requests a person can delete — ones that went nowhere, the same ones the Shop
 * screen offers to dismiss. One being looked for, waiting on a choice or in the basket is still the
 * helper's to finish, and what it added is how it knows what it may remove (AUT-4), so those stay. A
 * dismissed one is no longer shown, so there is nothing to tap.
 */
export const DeletableShoppingStatuses: readonly ShoppingStatus[] = [ShoppingStatus.failed, ShoppingStatus.saved];

/** HOU-158: what a person deleted, as the log line names it. */
export const DeletedThing = {
  backlogItem: "backlog-item",
  listItem: "list-item",
  list: "list",
  shoppingRequest: "shopping-request",
} as const;
export type DeletedThing = ValueOf<typeof DeletedThing>;

export const HelperKind = {
  shopping: "shopping",
} as const;
export type HelperKind = ValueOf<typeof HelperKind>;

export const LearningEventKind = {
  accept: ActionKind.accept,
  dismiss: ActionKind.notToday,
  snooze: ActionKind.snooze,
  handOver: ActionKind.handOver,
  done: ActionKind.done,
} as const;
export type LearningEventKind = ValueOf<typeof LearningEventKind>;
export const zLearningEventKind = z.enum(LearningEventKind);

export const DayPart = {
  morning: "morning",
  afternoon: "afternoon",
  evening: "evening",
} as const;
export type DayPart = ValueOf<typeof DayPart>;
export const zDayPart = z.enum(DayPart);

export const QuestionTopic = {
  choreRhythm: "chore-rhythm",
  jobLength: "job-length",
  sitterDays: "sitter-days",
} as const;
export type QuestionTopic = ValueOf<typeof QuestionTopic>;
export const zQuestionTopic = z.enum(QuestionTopic);

export const RhythmSource = {
  learned: "learned",
  answered: "answered",
  edited: "edited",
} as const;
export type RhythmSource = ValueOf<typeof RhythmSource>;
export const zRhythmSource = z.enum(RhythmSource);

export const WellbeingFactor = {
  soloKidHours: "solo-kid-hours",
  workEvents: "work-events",
  earlyStarts: "early-starts",
  hardMode: "hard-mode",
  doneCount: "done-count",
  health: "health",
} as const;
export type WellbeingFactor = ValueOf<typeof WellbeingFactor>;
export const zWellbeingFactor = z.enum(WellbeingFactor);

export const WellbeingFactorLabel: Record<WellbeingFactor, string> = {
  [WellbeingFactor.soloKidHours]: "Hours alone with the kids",
  [WellbeingFactor.workEvents]: "Work events",
  [WellbeingFactor.earlyStarts]: "Early starts",
  [WellbeingFactor.hardMode]: "Slow or sick day",
  [WellbeingFactor.doneCount]: "Things that got done",
  [WellbeingFactor.health]: "Health tracking (only if you turned it on)",
};

export const Intent = {
  capture: "capture",
  shopping: "shopping",
  setMode: "set-mode",
  oneThing: "one-thing",
  handOver: "hand-over",
  moveTomorrow: "move-tomorrow",
  respond: "respond",
  sitterBooked: "sitter-booked",
  arrival: "arrival",
  replan: "replan",
  timer: "timer",
  chat: "chat",
  answer: "answer",
} as const;
export type Intent = ValueOf<typeof Intent>;

/**
 * PLT-10: the tools whose work is too long for the agent step. Each declares one long step, which runs
 * in a child workflow of the job that asked, keyed `<job>:<tool>:<key>`.
 */
export const LongTool = {
  shop: "shop",
} as const;
export type LongTool = ValueOf<typeof LongTool>;
export const zLongTool = z.enum(LongTool);

export const ModelProvider = {
  practice: "practice",
  anthropic: "anthropic",
  openai: "openai",
} as const;
export type ModelProvider = ValueOf<typeof ModelProvider>;
export const zModelProvider = z.enum(ModelProvider);

/** PLT-12: which key the house uses for its AI provider: one set in the app, or the server's own. */
export const ModelKeySource = {
  settings: "settings",
  server: "server",
  /** One was set in the app but no longer opens (the server's storage key changed): the server's is in use. */
  unreadable: "unreadable",
} as const;
export type ModelKeySource = ValueOf<typeof ModelKeySource>;
export const zModelKeySource = z.enum(ModelKeySource);

/** PLT-12: what the provider said when the house tried a new key. */
export const ModelKeyCheck = {
  ok: "ok",
  refused: "refused",
  /** The provider knows the key but won't serve it: no credit or quota left. */
  rejected: "rejected",
  unreachable: "unreachable",
} as const;
export type ModelKeyCheck = ValueOf<typeof ModelKeyCheck>;
export const zModelKeyCheck = z.enum(ModelKeyCheck);

/** CAP-6: how an item got onto a shared list. Only a person's own taps change or remove one (PRV-1). */
export const ListItemSource = {
  /** Typed on the Lists screen. */
  person: "person",
  /** Said or typed to the house; the agent added it on that person's behalf. */
  agent: "agent",
  /** Brought over once from Family Lists. */
  import: "import",
} as const;
export type ListItemSource = ValueOf<typeof ListItemSource>;
export const zListItemSource = z.enum(ListItemSource);

/** CAP-6: what adding or renaming an item did. A list never holds the same item twice (case and surrounding spaces ignored). */
export const ListWriteOutcome = {
  added: "added",
  renamed: "renamed",
  duplicate: "duplicate",
} as const;
export type ListWriteOutcome = ValueOf<typeof ListWriteOutcome>;
export const zListWriteOutcome = z.enum(ListWriteOutcome);

/** HOU-150: how the mail receiver proved who sent an email on to orders@ (CH-3). */
export const SenderProof = {
  /** Gmail's auto-forward to us: the envelope `cal+caf_=<us>@gmail.com`, gmail.com's SPF and Google's ARC seal. */
  envelopeSpf: "envelope-spf",
  /** The From header's domain is the domain of a passing DKIM signature (a forward by hand). */
  authorDkim: "author-dkim",
} as const;
export type SenderProof = ValueOf<typeof SenderProof>;

/**
 * HOME-1: whose a Google calendar is. A person's own calendar is named by their person ID (`cal`,
 * `chloe`); `shared` is the household's shared calendar, whose events keep the attendee-email rule.
 */
export const CalendarOwnerKind = {
  shared: "shared",
} as const;
export type CalendarOwnerKind = ValueOf<typeof CalendarOwnerKind>;
