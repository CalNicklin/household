/** Router inputs (CODE-5). Outputs are the records in domain.ts and blocks.ts. */
import { z } from "zod";
import { zBlock } from "./blocks.ts";
import { zArrival, zCalendarCopy, zCalendarWatch, zContactRoleMetadata, zHourlyForecast, zJob, zLearningEvent, zListItem, zLocalTime, zNurseryEvent, zOtherContactMetadata, zPersonSettings, zProductOption, zQuestion, zRhythm, zRoutineParts, zRoutineSession, zRuleSpec, zSitterMetadata, zTelegramUserId } from "./domain.ts";
import { LongTool, RoutineTimesPerWeek, RoutineTitle, zActionKind, zBacklogTag, zChannel, zContactRole, zDayPart, zDeliveryChannel, zListWriteOutcome, zLongTool, zMeridiem, zModeKind, zModelKeyCheck, zModelProvider, zNotificationStatus, zPartOfDay, zReminderDay, zRoutineAnswer, zRoutineCondition, zShoppingStatus, zTimerKind, zWeekday } from "./enums.ts";
import { Limits } from "./limits.ts";
import { zInboundMessage, zIsoDateTime, zLocalDate, zNotifyInput } from "./message.ts";
import { zCron } from "./tools.ts";

export const zIdInput = z.object({ id: z.string() });
export const zPersonInput = z.object({ person: z.string() });
/** `index`: which capture of its message this is (0 = the first), so a retried job finds each item again (HOU-148). */
export const zBacklogCreateInput = z.object({ text: z.string().min(1), tags: z.array(zBacklogTag), createdVia: zChannel, sourceMessage: z.string(), index: z.number().int().min(0).optional() });
/** CAP-10: the most a reminder's words may be, so the list of them in each prompt stays small (OWASP LLM10). */
export const ReminderText = { maxChars: 200 } as const;
/**
 * CAP-10: a reminder from the message being handled; `index` as for a capture (HOU-148). GT-14: with
 * `cron` it repeats, and `date` and `time` are its first occurrence (one of the cron's own times).
 */
export const zRemindInput = z.object({
  text: z.string().min(1).max(ReminderText.maxChars),
  for: z.array(z.string()).min(1),
  date: z.iso.date(),
  time: zLocalTime.nullable(),
  createdVia: zChannel,
  sourceMessage: z.string(),
  index: z.number().int().min(0).optional(),
  cron: zCron.optional(),
});
/** GT-14: one occurrence of a repeating reminder: its day and time. */
export const zReminderOccurrence = z.object({ date: z.iso.date(), time: zLocalTime });
export type ReminderOccurrence = z.infer<typeof zReminderOccurrence>;
export const zLocalDateRangeInput = z.object({ from: z.iso.date(), to: z.iso.date() });
/**
 * CAP-10: when a reminder is for, as the model read it from someone's words. Rules turn these into a day
 * and a time (server/rules/remind.ts): nothing said is later today with no time.
 */
export const zReminderWhenFromWords = z.object({
  day: z
    .union([zReminderDay, zWeekday, z.iso.date()])
    .optional()
    .describe("The day they said: 'today' (also for 'tonight', 'later'), 'tomorrow', a weekday ('wed' for 'Wednesday': the next one, today included), or a date they named as YYYY-MM-DD. Leave out if they named no day."),
  clock: z
    .object({
      hour: z.number().int().min(0).max(23).describe("The hour as they said it: 8 for 'at 8' or '8pm', 19 for '19:15', 7 for '730'."),
      minute: z.number().int().min(0).max(59).optional().describe("Minutes past the hour: 30 for '7:30' or '730'. Leave out for 'at 8'."),
      meridiem: zMeridiem.optional().describe("am or pm, only if they said it. Leave out for 'at 8': the house works out which 8 o'clock."),
    })
    .optional()
    .describe("A clock time, only if they said one."),
  partOfDay: zPartOfDay
    .optional()
    .describe("A part of the day they said: morning, midday (also noon, lunchtime), afternoon, evening, tonight. Give it with a clock time too ('tonight at 8'), so 8 is evening."),
  inMinutes: z
    .number()
    .int()
    .min(1)
    .max(7 * 24 * 60)
    .optional()
    .describe("For 'in an hour' (60), 'in half an hour' (30), 'in 20 minutes' (20). Leave out day, clock and partOfDay then."),
});
export type ReminderWhenFromWords = z.infer<typeof zReminderWhenFromWords>;
/** CAP-10: the agent's remind input. */
export const zRemindFromWordsInput = zReminderWhenFromWords.extend({
  text: z.string().trim().min(1).max(ReminderText.maxChars).describe("The thing to do, in their words without 'remind me to': 'Call the dentist', 'Put the bins out'."),
  for: z
    .array(z.string().trim().min(1).max(40))
    .max(10)
    .optional()
    .describe("Who: 'me', 'us' (every adult), or adults by the name the house knows them by. Leave out for 'me'."),
});
export type RemindFromWordsInput = z.infer<typeof zRemindFromWordsInput>;
/** HOU-174: a change to one reminder in 'Reminders coming up': its number, and its new day or time. */
// limit: remindersListed
export const zReminderChangeFromWords = zReminderWhenFromWords.extend({
  reminder: z.number().int().min(1).max(Limits.remindersListed.value).describe("The reminder's number in 'Reminders coming up'."),
  noTime: z.boolean().optional().describe("true for 'later', 'any time', 'no time': it stays on its day with no time."),
});
export type ReminderChangeFromWords = z.infer<typeof zReminderChangeFromWords>;
// limit: remindersListed
export const zChangeRemindersInput = z.object({ changes: z.array(zReminderChangeFromWords).min(1).max(Limits.remindersListed.value) });
export type ChangeRemindersInput = z.infer<typeof zChangeRemindersInput>;
// limit: remindersListed
export const zCancelRemindersInput = z.object({ reminders: z.array(z.number().int().min(1).max(Limits.remindersListed.value)).min(1).max(Limits.remindersListed.value).describe("The numbers in 'Reminders coming up' of each reminder to cancel.") });
export type CancelRemindersInput = z.infer<typeof zCancelRemindersInput>;

/**
 * HOU-174: a person moves or re-times a reminder, or cancels it, when they ask. A job may do it only
 * from the message it is handling (PRV-1), like setting one.
 */
export const zReminderChangeInput = z.object({ id: z.string(), date: z.iso.date(), time: zLocalTime.nullable(), sourceMessage: z.string() });
export const zReminderCancelInput = z.object({ id: z.string(), sourceMessage: z.string() });
/**
 * HOU-174: open reminders on `from` or later, the ones a person could still change or cancel. HOU-177:
 * with `closed`, those already done, moved to the Backlog or cancelled instead, to say what became of one.
 */
export const zUpcomingRemindersInput = z.object({ from: z.iso.date(), closed: z.boolean().optional() });
/**
 * CAP-10: "Not now" or "Later" moves a reminder to another day, keeping its time. HOU-177: only from the
 * message of the person who tapped it (PRV-1), like a change or cancel.
 */
export const zReminderMoveInput = z.object({
  id: z.string(),
  date: z.iso.date(),
  sourceMessage: z.string(),
  /** GT-14: the occurrence of a repeating reminder that was tapped; one already past is left as it is. */
  occurrence: zReminderOccurrence.optional(),
});
/**
 * CAP-10: Done on a reminder. HOU-177: only from the message of the person who tapped it (PRV-1). GT-14:
 * Done on a repeating one closes only `occurrence` (left as it is when that one is already past) and
 * moves it on to `next`, one of its own times after it; null when its cron never comes round again.
 */
export const zReminderDoneInput = z.object({ id: z.string(), sourceMessage: z.string(), occurrence: zReminderOccurrence.optional(), next: zReminderOccurrence.nullable().optional() });
/**
 * GT-14: the reminders timer moves a repeating reminder on from `from` (its occurrence now) to `to`, a
 * later one of its own times, once `from` is over: its day has ended, or a later time has come.
 */
export const zReminderAdvanceInput = z.object({ id: z.string(), from: z.object({ date: z.iso.date(), time: zLocalTime.nullable() }), to: zReminderOccurrence });
/** GT-14: open repeating reminders on or before `to`, for the reminders timer to move on. */
export const zRepeatingRemindersInput = z.object({ to: z.iso.date() });
/** HOU-179: Done on a backlog item, as a reminder's: only from the message of the person who tapped it (PRV-1). */
export const zBacklogDoneInput = z.object({ id: z.string(), sourceMessage: z.string() });
/** CAP-10: open reminders with no time from before `today` become backlog items. */
export const zRemindersToBacklogInput = z.object({ today: z.iso.date() });
export const zBacklogSetTagsInput = z.object({ id: z.string(), tags: z.array(zBacklogTag) });

/**
 * RTN-1: one routine as the agent read it from someone's words or a photo of their plan: only the parts
 * they gave. A part left out is what the house assumes (once a week, half an hour, any time) and says so.
 * The model fills these; code checks them, keeps them within a session's bounds and places the sessions.
 */
export const zRoutineFromWords = z.object({
  title: z.string().trim().min(1).max(RoutineTitle.maxChars).describe("Its name as they said or wrote it, e.g. 'MTB', 'Guitar practice', 'Working in'."),
  timesPerWeek: z
    .number()
    .int()
    .min(RoutineTimesPerWeek.min)
    .max(RoutineTimesPerWeek.max)
    .optional()
    .describe("Sessions a week, only if they said how often: 'twice a week', '2 x per week' = 2; 'every day', 'everyday', 'daily' = 7; one named day per session ('Tuesdays and Thursdays') = 2. Leave out if not said."),
  minutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60)
    .optional()
    .describe("How long one session is, in minutes, only if they said: 'about 40 mins' = 40; '1.5hrs' = 90; 'an hour and a half' = 90; a range takes its longer end. Leave out if not said."),
  days: z
    .array(zWeekday)
    .max(zWeekday.options.length)
    .optional()
    .describe(
      "The days of the week it may go on, only if they named days or ruled some out. 'I can't do it on tue or Thursdays' = every other day: mon, wed, fri, sat, sun. 'Saturday or Sunday' = sat, sun. Leave out for any day; [] means any day.",
    ),
  conditions: z.array(zRoutineCondition).max(zRoutineCondition.options.length).optional().describe("Only conditions they asked for, from the list: in daylight, dry weather, mornings, evenings, weekdays, weekends. Leave out if none."),
});
export type RoutineFromWords = z.infer<typeof zRoutineFromWords>;
/** RTN-1: the agent's draft_routines input: every routine one message or photo asked for. */
// limit: routinesPerMessage
export const zDraftRoutinesInput = z.object({ routines: z.array(zRoutineFromWords).min(1).max(Limits.routinesPerMessage.value) });
export type DraftRoutinesInput = z.infer<typeof zDraftRoutinesInput>;
/** RTN-1: one change to a routine waiting to be saved: its number in the waiting list, and only the parts that change, each as it should now be. */
// limit: routinesPerMessage
export const zRoutineChangeFromWords = zRoutineFromWords.partial().extend({
  routine: z.number().int().min(1).max(Limits.routinesPerMessage.value).describe("The routine's number in 'Routines waiting to save' (1 for the first). Match the name they used, even misheard or misspelt: 'Mum' for 'MTB'."),
});
export type RoutineChangeFromWords = z.infer<typeof zRoutineChangeFromWords>;
/** RTN-1: the agent's change_routines input: every change one message made, one entry per routine. */
// limit: routinesPerMessage
export const zChangeRoutinesInput = z.object({ changes: z.array(zRoutineChangeFromWords).min(1).max(Limits.routinesPerMessage.value) });
export type ChangeRoutinesInput = z.infer<typeof zChangeRoutinesInput>;
/** RTN-1: the agent's answer_routines input. */
export type AnswerRoutinesInput = { answer: z.infer<typeof zRoutineAnswer> };
export const zAnswerRoutinesInput = z.object({ answer: zRoutineAnswer.describe("save: they said yes ('yes', 'save them', 'looks good'). discard: they said no ('no', 'forget it', 'not these').") });

/** RTN-1: one routine the house understood from a message, kept as a draft until its owner saves it; `index` is its position among that message's (HOU-148). */
// limit: routinesPerMessage
export const zRoutineDraftInput = z.object({
  routine: zRoutineParts,
  createdVia: zChannel,
  sourceMessage: z.string(),
  index: z.number().int().min(0).max(Limits.routinesPerMessage.value - 1),
});
/**
 * RTN-1: a change to one part of a routine still waiting to be saved, said in the chat ("make it four
 * times a week"); any part left out is kept. `sourceMessage` is the message that asked for the change.
 */
export const zRoutineSetInput = zRoutineParts.partial().extend({ id: z.string(), sourceMessage: z.string() });
/** RTN-1: save, or turn down, routines waiting to be saved, because their owner said so in `sourceMessage`. */
export const zRoutineIdsInput = z.object({ ids: z.array(z.string()).min(1), sourceMessage: z.string() });
/** RTN-1: a person's routines still waiting to be saved: the ones their latest ask since `since` drafted. */
export const zPendingRoutinesInput = z.object({ owner: z.string(), since: zIsoDateTime });
/**
 * RTN-3: one week's sessions for some routines, as the rules placed them: each placed session's time,
 * and how many had no room. `toldInChat` when the reply to the person who saved them says so.
 */
export const zPlaceSessionsInput = z.object({
  week: zLocalDate,
  // limit: sessionsPlacedAtOnce
  placed: z.array(z.object({ routine: z.string(), startsAt: zIsoDateTime, endsAt: zIsoDateTime })).max(Limits.sessionsPlacedAtOnce.value),
  // limit: sessionsPlacedAtOnce
  unplaced: z.array(z.object({ routine: z.string(), count: z.number().int().min(1).max(RoutineTimesPerWeek.max) })).max(Limits.sessionsPlacedAtOnce.value),
  toldInChat: z.boolean(),
});
export type PlaceSessionsInput = z.infer<typeof zPlaceSessionsInput>;
/**
 * RTN-3: the sessions written, or `clashed` (and nothing written) when another placing wrote one of the
 * same person's sessions on top of these meanwhile: the caller reads the week again and places afresh.
 */
export const zPlaceSessionsOutput = z.object({ sessions: z.array(zRoutineSession), clashed: z.boolean() });
export type PlaceSessionsOutput = z.infer<typeof zPlaceSessionsOutput>;
/** RTN-4: the event the house made for a placed session on its owner's calendar (`calendarId/eventId`). */
export const zSessionOnCalendarInput = z.object({ session: z.string(), calendarEvent: z.string().min(1) });
export const zPersonExport = z.record(z.string(), z.unknown());

export const zResolveIdentityInput = z.object({ channel: zChannel, address: z.string() });
export const zLoginInput = z.object({ username: z.string(), password: z.string() });
/**
 * HOU-156: a mode starts now unless `startsAt` names a later time ("we're away this weekend"). For
 * `normal`, the span from start to `endsAt` is cleared of other modes, and the row recorded for it
 * lasts no time (it ends where it starts), so it never shows as a day's mode.
 */
export const zSetModeRequest = z.object({ mode: zModeKind, startsAt: z.iso.datetime({ offset: true }).optional(), endsAt: z.iso.datetime({ offset: true }) });
export const zPersonSettingsPatch = zPersonSettings.omit({ person: true }).partial();
export const zHouseholdSettingsPatch = z.object({ retainMessages: z.boolean() }).partial();

/** PLT-12: a new AI provider key, pasted in Settings. It goes no further than the views layer in plain text. */
// limit: modelKeyChars
export const zModelKeyInput = z.object({ key: z.string().trim().min(8).max(Limits.modelKeyChars.value) });
/** PLT-12: what the household domain keeps: the key sealed with the server's storage key, and its last four characters. */
export const zStoreModelKeyInput = z.object({ sealed: z.string().min(1), last4: z.string().length(4) });
export const zSetModelKeyOutput = z.object({ result: zModelKeyCheck });
export const zRuleCreateInput = z.object({ spec: zRuleSpec });
export const zRuleUpdateInput = z.object({ id: z.string(), spec: zRuleSpec });
/** GT-21: contacts, all of them or those with one role. */
export const zContactsInput = z.object({ role: zContactRole.optional() }).optional();
/** PRV-8: a contact's address on a channel, found by their name. */
export const zContactAddressInput = z.object({ name: z.string(), channel: z.string() });
/** PRO-2: "Hannah's doing Thursday": `contact` is the sitter's name as they said it. */
export const zBookingInput = z.object({ contact: z.string(), date: z.iso.date() });
/** GT-22: the most a contact's name may be; a name, not a description. */
export const ContactName = { maxChars: 60 } as const;
const zContactName = z.string().trim().min(1).max(ContactName.maxChars).describe("Their name as people in the house call them, e.g. 'Hannah'. Never an adult's name.");
/**
 * GT-22: someone a person told us about. A job adds one only from the message it is handling
 * (`sourceMessage`, PRV-1). It never carries an identity: those come only from the seed or Settings (PRV-8).
 */
export const zContactAddInput = z.intersection(z.object({ name: zContactName, sourceMessage: z.string().optional() }), zContactRoleMetadata);
/**
 * GT-22: a change to a contact. Left out is unchanged; a new role with no metadata starts that role's
 * metadata empty. Metadata is checked against the role the contact ends up with.
 */
export const zContactChangeInput = z.object({
  id: z.string(),
  name: zContactName.optional(),
  role: zContactRole.optional(),
  metadata: z.union([zSitterMetadata, zOtherContactMetadata]).optional(),
  sourceMessage: z.string().optional(),
});
export const zNurseryEventInput = zNurseryEvent.omit({ id: true });
export const zWellbeingIdeaInput = z.object({ text: z.string().min(1) });
export const zDateRangeInput = z.object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) });

export const zAcceptMessageInput = zInboundMessage;
export const zAcceptMessageOutput = z.object({ messageId: z.string(), duplicate: z.boolean() });
export const zJobStartInput = z.object({ id: z.string(), messageId: z.string(), provider: zModelProvider, model: z.string() });
export const zJobFinishInput = zJob.pick({ id: true, intent: true, status: true, inputTokens: true, outputTokens: true, costMicros: true, durationMs: true, toolCalls: true, error: true });
/**
 * QA-8 / QA-10: model usage a job's child workflow (a long step's replan) adds after the job has finished.
 * `source` is the child workflow's ID: one source adds once, however often its step re-runs.
 */
export const zJobUsageInput = zJob.pick({ id: true, inputTokens: true, outputTokens: true, costMicros: true }).extend({ source: z.string() });
/**
 * PLT-10: what a tool hands its long step. One variant per `LongTool`; the job starts a child workflow
 * for each and never waits on it.
 */
export const zLongStep = z.discriminatedUnion("tool", [
  /** AUT-1 / AUT-3: add one shopping request through the sealed helper; `sku` is the answer to the question. */
  z.object({ tool: z.literal(LongTool.shop), requestId: z.string(), sku: z.string().nullable() }),
]);
export type LongStep = z.infer<typeof zLongStep>;
/** PLT-10: what a long step reports back to the job that started it. */
export const zLongStepReport = z.object({ tool: zLongTool, key: z.string(), outcome: z.string(), runId: z.string().nullable() });
export type LongStepReport = z.infer<typeof zLongStepReport>;
export const zDropInput = z.object({ channel: zChannel, address: z.string(), reason: z.string() });
/** CH-3: who was dropped on a channel, newest first, so an adult can find their own ID (never any message text). */
export const zDroppedSendersInput = z.object({ channel: zChannel });
export const zDroppedSender = z.object({ address: z.string(), lastAt: z.iso.datetime({ offset: true }), times: z.number().int() });
export type DroppedSender = z.infer<typeof zDroppedSender>;
/** CH-3: an adult's Telegram user ID, set (or replaced) on the server after setup. */
export const zSetTelegramIdInput = z.object({ person: z.string(), telegram: zTelegramUserId });
export const zSetTelegramIdResult = z.object({ person: z.string(), telegram: z.string(), replaced: z.array(z.string()) });
export const zEnqueueNotificationInput = zNotifyInput.extend({ channel: zDeliveryChannel, status: zNotificationStatus, jobId: z.string().nullable() });
export const zMarkNotificationInput = z.object({ id: z.string(), status: zNotificationStatus, externalId: z.string().optional() });
export const zNotificationsForInput = z.object({ person: z.string().optional(), statuses: z.array(zNotificationStatus) });
export const zReplyInput = z.object({ person: z.string().nullable(), channel: zChannel, text: z.string(), inReplyTo: z.string() });
export const zRepliesForInput = z.object({ person: z.string(), since: z.iso.datetime({ offset: true }).optional() });
/** HOU-159: a person's own app messages since a time (the start of today), each with the house's reply. */
export const zExchangesForInput = z.object({ person: z.string(), since: z.iso.datetime({ offset: true }) });
export const zExchange = z.object({
  id: z.string(),
  text: z.string(),
  redacted: z.boolean(),
  receivedAt: z.iso.datetime({ offset: true }),
  /**
   * True for a one-tap button press (CH-8): a tap, not something said. Read from the attachments or,
   * once they are redacted (PRV-5), from the job's `tap:` intent.
   */
  tap: z.boolean(),
  /** HOU-173: for a tap, which button it was (read the same way as `tap`); null for something said. */
  action: zActionKind.nullable(),
  reply: z.object({ id: z.string(), text: z.string(), createdAt: z.iso.datetime({ offset: true }) }).nullable(),
  /** The message's job, if it has started: how it stands, and what its tools returned. */
  job: zJob.pick({ status: true, toolCalls: true }).nullable(),
});
export const zTimerRunInput = z.object({ timer: zTimerKind, scheduledFor: z.iso.datetime({ offset: true }), missed: z.boolean() });

export const zDateInput = z.object({ date: z.iso.date() });
export const zSavePlanInput = z.object({ date: z.iso.date(), blocks: z.array(zBlock), inputs: z.record(z.string(), z.unknown()), trigger: z.string(), jobId: z.string().nullable() });
/**
 * HOU-173: where "Pencil it in" puts a backlog pick — the day and part of day its slot was found in.
 * It travels as the accept action's value and is kept as the response's, written "2026-11-04 morning".
 */
export const zPencilSlot = z.object({ date: z.iso.date(), dayPart: zDayPart });
export type PencilSlot = z.infer<typeof zPencilSlot>;
export const zRespondInput = z.object({ ref: z.string(), action: zActionKind, channel: zChannel, date: z.iso.date(), value: z.string().nullable() });
export const zHandOverInput = z.object({ ref: z.string(), title: z.string(), to: z.string() });
export const zSaveForecastInput = z.object({ date: z.iso.date(), hours: z.array(zHourlyForecast) });
export const zOfferInput = z.object({ itemId: z.string(), date: z.iso.date(), person: z.string().nullable() });
/**
 * HOME-1 / CH-6: one sync of every calendar the house reads. `calendarIds` are the calendars read now;
 * copies from any other calendar are dropped. `syncTokens` holds each calendar's next sync token.
 */
export const zCalendarSyncInput = z.object({
  upserts: z.array(zCalendarCopy),
  deletedExternalIds: z.array(z.string()),
  syncTokens: z.record(z.string(), z.string()),
  calendarIds: z.array(z.string()).min(1),
  /**
   * Whether the shared calendar was read this time (or the house reads none). Copies from before
   * calendars were recorded all came from it, so they go only then.
   */
  sharedRead: z.boolean(),
});
/** CH-6: record a push channel the house just opened (it is in use until closed). */
export const zRecordWatchInput = zCalendarWatch.omit({ closedAt: true });
export const zCalendarSyncOutput = z.object({ changedDates: z.array(z.iso.date()) });
export const zArrivalInput = zArrival.omit({ id: true, createdAt: true }).extend({ sourceKey: z.string() });

export const zLearningEventInput = zLearningEvent.omit({ id: true });
export const zRhythmInput = zRhythm.omit({ id: true });
export const zSubjectInput = z.object({ subject: z.string() });
export const zAskQuestionInput = zQuestion.omit({ id: true, answer: true });
export const zAnswerQuestionInput = z.object({ id: z.string(), answer: z.string() });
export const zPreferenceInput = z.object({ kind: z.string(), subject: z.string(), value: z.string(), sentence: z.string() });
export const zForgetInput = z.object({ kind: z.string(), subject: z.string() });
export const zScoreRangeInput = z.object({ person: z.string(), from: z.iso.date(), to: z.iso.date() });
export const zWellbeingNudgeInput = z.object({ about: z.string(), to: z.string(), date: z.iso.date() });
export const zMuteInput = z.object({ person: z.string(), until: z.iso.datetime({ offset: true }) });
export const zHealthEntryInput = z.object({ date: z.iso.date(), heavy: z.boolean() });
export const zShoppingRequestInput = z.object({ item: z.string().min(1), sourceMessage: z.string() });
export const zShoppingRequestUpdate = z.object({ id: z.string(), status: zShoppingStatus, chosen: zProductOption.nullable(), options: z.array(zProductOption) });
/** `person` is whose request it ran for, kept on the run for PRV-7 once the request is deleted (HOU-158). */
export const zShoppingRunInput = z.object({ requestId: z.string(), person: z.string(), log: z.array(z.object({ at: z.iso.datetime({ offset: true }), line: z.string() })), screenshots: z.array(z.string()) });
export const zBasketAddInput = z.object({ requestId: z.string(), sku: z.string(), name: z.string() });
export const zSummaryInput = z.object({ person: z.string(), deliveryDate: z.iso.date() });

export const zScreenInput = z.object({ date: z.iso.date().optional() });
export const zEditRhythmInput = z.object({ id: z.string(), everyDays: z.number().int().min(1) });
export const zForgetSentenceInput = z.object({ id: z.string(), kind: z.string() });

/** CAP-6: the lists domain. Names and items are trimmed; an empty one is refused. */
export const zListCreateInput = z.object({ name: z.string().trim().min(1), emoji: z.string().trim().min(1) });
export const zListUpdateInput = z.object({ id: z.string(), name: z.string().trim().min(1).optional(), emoji: z.string().trim().min(1).optional() });
/** `sourceMessage` is the message a job is handling when the house adds it (PRV-1); null when a person types it on the Lists screen. */
export const zListItemAddInput = z.object({ listId: z.string(), text: z.string().trim().min(1), sourceMessage: z.string().nullable() });
export const zListItemCheckInput = z.object({ id: z.string(), checked: z.boolean() });
export const zListItemRenameInput = z.object({ id: z.string(), text: z.string().trim().min(1) });
/** The item as it now stands; on `duplicate` it is the one already on the list, unchanged. */
export const zListWriteResult = z.object({ outcome: zListWriteOutcome, item: zListItem });
export type ListWriteResult = z.infer<typeof zListWriteResult>;
/** A one-off copy of Family Lists (order, ticks and emoji kept). */
export const zListImportInput = z.object({
  lists: z.array(
    z.object({
      name: z.string().trim().min(1),
      emoji: z.string().trim().min(1),
      position: z.number().int(),
      createdAt: z.iso.datetime({ offset: true }),
      items: z.array(z.object({ text: z.string().trim().min(1), checked: z.boolean(), position: z.number().int(), createdAt: z.iso.datetime({ offset: true }) })),
    }),
  ),
});
export type ListImportInput = z.infer<typeof zListImportInput>;
export const zListImportOutput = z.object({ lists: z.number().int(), items: z.number().int() });
