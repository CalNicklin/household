import {
  ActorKind,
  type BacklogItem,
  BacklogStatus,
  DeletedThing,
  Limits,
  type Reminder,
  type ReminderOccurrence,
  ReminderStatus,
  type Routine,
  type RoutineSession,
  RoutineSessionStatus,
  RoutineStatus,
  Weekday,
  WeekdayOrder,
  zBacklogCreateInput,
  zBacklogDoneInput,
  zBacklogItem,
  zBacklogSetTagsInput,
  zIdInput,
  zLocalDateRangeInput,
  zPendingRoutinesInput,
  zPersonInput,
  zPlaceSessionsInput,
  zPlaceSessionsOutput,
  zReminder,
  zReminderAdvanceInput,
  zReminderCancelInput,
  zReminderChangeInput,
  zReminderDoneInput,
  zReminderMoveInput,
  zRemindersToBacklogInput,
  zRemindInput,
  zRepeatingRemindersInput,
  zRoutine,
  zRoutineDraftInput,
  zRoutineIdsInput,
  zRoutineSession,
  zRoutineSetInput,
  zSessionOnCalendarInput,
  zUpcomingRemindersInput,
} from "@household/contracts";
import { Cron } from "croner";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { DomainDb } from "../../db/index.ts";
import { iso } from "../../db/map.ts";
import { addLocalDays, atLocal, localDate, localTime, startOfLocalDay, weekdayOf } from "../../time.ts";
import { actingPerson, type Actor, actorProcedure, forbid, logDeleted, personProcedure, readProcedure, router, systemProcedure } from "../../trpc.ts";
import * as schema from "./schema.ts";

export type BacklogDb = DomainDb<typeof schema>;

const toItem = (r: typeof schema.items.$inferSelect): BacklogItem => ({
  id: r.id,
  text: r.text,
  tags: r.tags,
  confirmedTags: r.confirmedTags,
  neededBy: r.neededBy === null ? null : iso(r.neededBy),
  status: r.status,
  notNowCount: r.notNowCount,
  createdBy: r.createdBy,
  createdVia: r.createdVia,
  createdAt: iso(r.createdAt),
});

const toReminder = (r: typeof schema.reminders.$inferSelect): Reminder => ({
  id: r.id,
  text: r.text,
  for: r.for,
  date: r.date,
  time: r.time,
  askedBy: r.askedBy,
  createdVia: r.createdVia,
  status: r.status,
  createdAt: iso(r.createdAt),
  cron: r.cron,
});

const MINUTE_MS = 60_000;

/** GT-14: an occurrence, or a stored day and time, in one comparable string ("2026-11-02T07:00"; no time is the day's end). */
const stamp = (o: { date: string; time: string | null }) => `${o.date}T${o.time ?? "24:00"}`;

/**
 * GT-14: whether `o` is one of a cron's own times in the house's time zone. The domain runs no rules
 * (they work out which occurrence comes next); it only checks that a repeating reminder is ever put at
 * a time its own cron gives, so repeating can never move one anywhere else.
 */
function isCronTime(cron: string, o: ReminderOccurrence, timeZone: string): boolean {
  const [h, m] = o.time.split(":").map(Number);
  const at = atLocal(o.date, h ?? 0, m ?? 0, timeZone);
  if (localDate(at, timeZone) !== o.date || localTime(at, timeZone) !== o.time) return false;
  return new Cron(cron, { timezone: timeZone, paused: true }).nextRun(new Date(at.getTime() - 1))?.getTime() === at.getTime();
}

/** GT-14: a later one of a repeating reminder's own times than where it is now: the only place repeating may move it. */
const isLaterCronTime = (r: Pick<Reminder, "date" | "time">, cron: string, o: ReminderOccurrence, timeZone: string) => stamp(o) > stamp(r) && isCronTime(cron, o, timeZone);

/** GT-14: is the reminder still at this occurrence? A tap on one already past changes nothing. */
const isAt = (r: Pick<Reminder, "date" | "time">, o: ReminderOccurrence | undefined) => o === undefined || stamp(r) === stamp(o);

const toSession = (s: typeof schema.routineSessions.$inferSelect, r: Pick<typeof schema.routines.$inferSelect, "owner" | "title">): RoutineSession => ({
  id: s.id,
  routine: s.routineId,
  owner: r.owner,
  title: r.title,
  week: s.week,
  status: s.status,
  startsAt: s.startsAt === null ? null : iso(s.startsAt),
  endsAt: s.endsAt === null ? null : iso(s.endsAt),
  toldInChat: s.toldInChat,
  decidedAt: iso(s.decidedAt),
  calendarEvent: s.calendarEvent,
});

const toRoutine = (r: typeof schema.routines.$inferSelect): Routine => ({
  id: r.id,
  owner: r.owner,
  title: r.title,
  timesPerWeek: r.timesPerWeek,
  minutes: r.minutes,
  conditions: r.conditions,
  days: WeekdayOrder.filter((d) => r.days.includes(d)),
  status: r.status,
  createdVia: r.createdVia,
  sourceMessage: r.sourceMessage,
  createdAt: iso(r.createdAt),
});

/**
 * HOU-174: a change a person asked for to a reminder, with who asked and who set it. The change itself
 * is the person acting (PRV-1), whether they tapped it or said it to the house.
 */
function logReminderChange(change: "retimed" | "cancelled" | "done" | "moved", r: Reminder, by: string, to: Pick<Reminder, "date" | "time"> | null): void {
  console.info(JSON.stringify({ event: "reminder-changed-by-person", change, id: r.id, by, askedBy: r.askedBy, from: { date: r.date, time: r.time }, to }));
}

/** GT-14: a new reminder's cron (null for a one-off). A repeating one starts at one of its own times. */
function cronOfNew(first: Pick<Reminder, "date" | "time"> & { cron?: string | undefined }, timeZone: string): string | null {
  const { cron } = first;
  if (cron === undefined) return null;
  if (first.time === null || !isCronTime(cron, { date: first.date, time: first.time }, timeZone))
    forbid(`GT-14: a repeating reminder starts at one of its cron's own times; ${first.date} ${first.time ?? "with no time"} is not one of "${cron}"`);
  return cron;
}

/** GT-14: where Done moves a repeating reminder: `next`, one of its own times after the one done; null for a one-off, or one that never comes round again. */
function nextAfterDone(r: Reminder, next: ReminderOccurrence | null | undefined, timeZone: string): ReminderOccurrence | null {
  if (r.cron === null) return null;
  if (next === undefined) forbid("GT-14: Done on a repeating reminder needs its next occurrence (null when there is none)");
  if (next !== null && !isLaterCronTime(r, r.cron, next, timeZone)) forbid(`GT-14: ${next.date} ${next.time} is not one of this reminder's own times after ${r.date}`);
  return next;
}

/** HOU-174: only a person, or a job acting on the message that person sent, may change or cancel a reminder. */
function askingPerson(actor: Actor, sourceMessage: string, thing = "a reminder"): string {
  const person = actingPerson(actor);
  if (person === null) forbid(`PRV-1: only a person can change ${thing}`);
  if (actor.kind === ActorKind.agent && actor.message !== sourceMessage) forbid(`PRV-1: a job can only change ${thing} from the message it is handling`);
  return person;
}

export function backlogRouter(db: BacklogDb, timeZone: string) {
  const reminderRow = async (id: string) => {
    const row = await db.query.reminders.findFirst({ where: eq(schema.reminders.id, id) });
    if (row === undefined) forbid(`no reminder ${id}`);
    return row;
  };
  /**
   * CAP-10: the reminder a person's tap acts on, and who tapped (HOU-177: only them, from their own
   * message). `open` is false when it is closed, or (GT-14) the occurrence tapped is already past.
   */
  const tappedReminder = async (actor: Actor, input: { id: string; sourceMessage: string; occurrence?: ReminderOccurrence | undefined }) => {
    const by = askingPerson(actor, input.sourceMessage);
    const reminder = toReminder(await reminderRow(input.id));
    return { by, reminder, open: reminder.status === ReminderStatus.open && isAt(reminder, input.occurrence) };
  };
  /** CAP-10: open reminders matching `when`, by day and time. HOU-177: or only the closed ones. */
  const openReminders = async (when: SQL | undefined, closed = false) =>
    (
      await db
        .select()
        .from(schema.reminders)
        .where(and(closed ? ne(schema.reminders.status, ReminderStatus.open) : eq(schema.reminders.status, ReminderStatus.open), when))
        .orderBy(asc(schema.reminders.date), asc(schema.reminders.time), asc(schema.reminders.createdAt))
    ).map(toReminder);
  const setReminder = async (ctx: { publish: (t: "backlog") => void }, id: string, values: Partial<typeof schema.reminders.$inferInsert>) => {
    const [row] = await db.update(schema.reminders).set(values).where(eq(schema.reminders.id, id)).returning();
    if (row === undefined) throw new Error("update failed");
    ctx.publish("backlog");
    return toReminder(row);
  };
  const get = async (id: string) => {
    const row = await db.query.items.findFirst({ where: eq(schema.items.id, id) });
    if (row === undefined) forbid(`no backlog item ${id}`);
    return row;
  };
  const update = async (ctx: { publish: (t: "backlog") => void }, id: string, values: Partial<typeof schema.items.$inferInsert>) => {
    const [row] = await db.update(schema.items).set(values).where(eq(schema.items.id, id)).returning();
    if (row === undefined) throw new Error("update failed");
    ctx.publish("backlog");
    return toItem(row);
  };
  /**
   * RTN-1: a person's own routines, by id, for a change they asked for in the chat: only them, or a job
   * acting on the message they sent (PRV-1). Anyone else's, or one that isn't there, is refused.
   */
  const ownRoutines = async (actor: Actor, sourceMessage: string, ids: readonly string[]) => {
    const person = askingPerson(actor, sourceMessage, "a routine");
    const rows = await db.select().from(schema.routines).where(inArray(schema.routines.id, [...ids]));
    if (rows.length !== new Set(ids).size) forbid("no such routine");
    if (rows.some((r) => r.owner !== person)) forbid("PRV-1: only its owner can change a routine");
    // RTN-1: a routine is read back before anything happens to it, so the message that asked for it
    // can't also change, save or turn it down: only a later reply can.
    if (rows.some((r) => r.sourceMessage === sourceMessage)) forbid("RTN-1: a routine waits for a reply once it has been read back");
    return rows;
  };
  /**
   * RTN-3: write one week's sessions as the rules placed them. Only saved routines, only the owner's own
   * when a job acting for them places them (`owner`), each session inside that week, and no more than
   * a routine's times a week. One placing at a time per week (an advisory lock): a routine that already
   * has that week's sessions keeps them, so each week is placed once; and if another placing wrote one
   * of the same person's sessions on top of these meanwhile, nothing is written and the caller places afresh.
   */
  const placeSessions = async (ctx: { now: Date; publish: (t: "backlog") => void }, input: z.infer<typeof zPlaceSessionsInput>, owner: string | null) => {
    const ids = [...new Set([...input.placed.map((p) => p.routine), ...input.unplaced.map((u) => u.routine)])];
    if (ids.length === 0) return { sessions: [], clashed: false };
    if (weekdayOf(input.week) !== Weekday.mon) forbid("RTN-3: a week starts on a Monday");
    // Only the weeks the next four weeks touch, from this one.
    const today = localDate(ctx.now, timeZone);
    // limit: routineDaysAhead
    const lastWeek = addLocalDays(today, Limits.routineDaysAhead.value - 1);
    if (input.week < addLocalDays(today, -6) || input.week > lastWeek) forbid("RTN-3: a week within the next four weeks");
    const routines = await db.select().from(schema.routines).where(inArray(schema.routines.id, ids));
    if (routines.length !== ids.length || routines.some((r) => r.status !== RoutineStatus.active)) forbid("RTN-3: only a saved routine has sessions");
    if (owner !== null && routines.some((r) => r.owner !== owner)) forbid("PRV-1: a job can only place its own person's routines");
    const byId = new Map(routines.map((r) => [r.id, r]));
    // Between the week's Monday and the next, in the house's time zone, and as long as the routine says.
    const weekStart = startOfLocalDay(input.week, timeZone).getTime();
    const weekEnd = startOfLocalDay(addLocalDays(input.week, 7), timeZone).getTime();
    for (const p of input.placed) {
      const starts = new Date(p.startsAt).getTime();
      const ends = new Date(p.endsAt).getTime();
      const minutes = byId.get(p.routine)?.minutes ?? 0;
      if (starts < weekStart || ends > weekEnd || ends - starts !== minutes * MINUTE_MS) forbid("RTN-3: a session is placed inside its week, as long as its routine");
    }
    for (const r of routines) {
      const count = input.placed.filter((p) => p.routine === r.id).length + input.unplaced.filter((u) => u.routine === r.id).reduce((n, u) => n + u.count, 0);
      if (count > r.timesPerWeek) forbid("RTN-3: no more sessions than the routine's times a week");
    }
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`routine-sessions:${input.week}`}, 0))`);
      const week = await tx.query.routineSessions.findMany({ where: eq(schema.routineSessions.week, input.week), with: { routine: true } });
      const done = new Set(week.map((e) => e.routineId));
      // Only sessions of routines still saved are taken, as `routineSessions` (what the planner read) has it.
      const existing = week.filter((e) => e.routine.status === RoutineStatus.active);
      const placed = input.placed.filter((p) => !done.has(p.routine));
      const clashed = placed.some((p) => {
        const mine = byId.get(p.routine)?.owner;
        return existing.some((e) => e.routine.owner === mine && e.startsAt !== null && e.endsAt !== null && e.startsAt < new Date(p.endsAt) && e.endsAt > new Date(p.startsAt));
      });
      if (clashed) return { written: [], clashed: true };
      const rows = [
        ...placed.map((p) => ({ routineId: p.routine, status: RoutineSessionStatus.placed, startsAt: new Date(p.startsAt), endsAt: new Date(p.endsAt) })),
        ...input.unplaced.filter((u) => !done.has(u.routine)).flatMap((u) => Array.from({ length: u.count }, () => ({ routineId: u.routine, status: RoutineSessionStatus.unplaced, startsAt: null, endsAt: null }))),
      ].map((r) => ({ ...r, week: input.week, toldInChat: input.toldInChat, decidedAt: ctx.now }));
      return { written: rows.length === 0 ? [] : await tx.insert(schema.routineSessions).values(rows).returning(), clashed: false };
    });
    if (result.written.length > 0) ctx.publish("backlog");
    return {
      clashed: result.clashed,
      sessions: result.written.flatMap((w) => {
        const r = byId.get(w.routineId);
        return r === undefined ? [] : [toSession(w, r)];
      }),
    };
  };
  return router({
    list: readProcedure.output(z.array(zBacklogItem)).query(async () => (await db.select().from(schema.items).orderBy(desc(schema.items.createdAt))).map(toItem)),

    get: readProcedure.input(zIdInput).output(zBacklogItem.nullable()).query(async ({ input }) => {
      const row = await db.query.items.findFirst({ where: eq(schema.items.id, input.id) });
      return row === undefined ? null : toItem(row);
    }),

    /**
     * CAP-1. A job may create an item only from the person's own message (PRV-1): the author is
     * the person who said it and the source message must be the one the job is handling.
     */
    create: actorProcedure
      .input(zBacklogCreateInput)
      .output(zBacklogItem)
      .mutation(async ({ ctx, input }) => {
        const author = actingPerson(ctx.actor);
        if (author === null) forbid("PRV-1: a backlog item must be written by a person");
        if (ctx.actor.kind === ActorKind.agent && ctx.actor.message !== input.sourceMessage) forbid("PRV-1: a job can only capture the message it is handling");
        // One message can capture several jobs; a retried job (whose model may word them differently)
        // finds each again by its position, so nothing is written twice (HOU-148).
        const index = input.index ?? 0;
        const key = index === 0 ? input.sourceMessage : `${input.sourceMessage}#${index}`;
        const existing = await db.query.items.findFirst({ where: eq(schema.items.sourceMessage, key) });
        if (existing !== undefined) return toItem(existing);
        const [row] = await db
          .insert(schema.items)
          .values({ text: input.text, tags: [...new Set(input.tags)], neededBy: input.neededBy === undefined ? null : new Date(input.neededBy), createdBy: author, createdVia: input.createdVia, sourceMessage: key, createdAt: ctx.now })
          .returning();
        if (row === undefined) throw new Error("insert failed");
        ctx.publish("backlog");
        return toItem(row);
      }),

    /** CAP-3: one tap fixes a wrong tag. Only a person can change tags. */
    setTags: personProcedure.input(zBacklogSetTagsInput).output(zBacklogItem).mutation(async ({ ctx, input }) => {
      await get(input.id);
      return update(ctx, input.id, { tags: [...new Set(input.tags)], confirmedTags: true });
    }),

    /** CAP-5: the third "not now" parks it. Recorded for the person who tapped. */
    notNow: actorProcedure.input(zIdInput).output(zBacklogItem).mutation(async ({ ctx, input }) => {
      const person = actingPerson(ctx.actor);
      if (person === null) forbid("needs a person");
      const item = await get(input.id);
      await db.insert(schema.notNows).values({ itemId: item.id, person, createdAt: ctx.now });
      const count = item.notNowCount + 1;
      // limit: notNowParkThreshold
      const parked = count >= Limits.notNowParkThreshold.value;
      const [row] = await db
        .update(schema.items)
        .set({ notNowCount: count, status: parked ? BacklogStatus.parked : item.status })
        .where(eq(schema.items.id, item.id))
        .returning();
      if (row === undefined) throw new Error("update failed");
      ctx.publish("backlog");
      return toItem(row);
    }),

    /**
     * Done, because a person tapped it (on a card, or the Backlog's "…" menu). HOU-179: only a person, or a
     * job acting on the message they sent (PRV-1), never the system or a job handling another message.
     */
    markDone: actorProcedure.input(zBacklogDoneInput).output(zBacklogItem).mutation(async ({ ctx, input }) => {
      askingPerson(ctx.actor, input.sourceMessage, "a backlog item");
      await get(input.id);
      return update(ctx, input.id, { status: BacklogStatus.done, doneAt: ctx.now });
    }),

    /** CAP-5: until you bring it back. */
    bringBack: personProcedure.input(zIdInput).output(zBacklogItem).mutation(async ({ ctx, input }) => {
      await get(input.id);
      return update(ctx, input.id, { status: BacklogStatus.active, notNowCount: 0 });
    }),

    /**
     * Only a person can delete a backlog item (PRV-1), any adult's, from the app (HOU-158). It is gone
     * from the backlog at once and from today's plan when it is next drawn. Logged with who did it.
     */
    remove: personProcedure.input(zIdInput).mutation(async ({ ctx, input }) => {
      const [row] = await db.delete(schema.items).where(eq(schema.items.id, input.id)).returning();
      if (row === undefined) return;
      logDeleted(DeletedThing.backlogItem, row.id, ctx.actor.person, row.createdBy);
      ctx.publish("backlog");
    }),

    /**
     * CAP-10: a reminder someone asked for. As with a capture (PRV-1), a job may write one only from the
     * person's own message, as that person; a retried job finds it again by its position.
     */
    remind: actorProcedure
      .input(zRemindInput)
      .output(zReminder)
      .mutation(async ({ ctx, input }) => {
        const author = actingPerson(ctx.actor);
        if (author === null) forbid("PRV-1: a reminder must be asked for by a person");
        if (ctx.actor.kind === ActorKind.agent && ctx.actor.message !== input.sourceMessage) forbid("PRV-1: a job can only set a reminder from the message it is handling");
        const index = input.index ?? 0;
        const key = index === 0 ? input.sourceMessage : `${input.sourceMessage}#${index}`;
        const existing = await db.query.reminders.findFirst({ where: eq(schema.reminders.sourceMessage, key) });
        if (existing !== undefined) return toReminder(existing);
        const cron = cronOfNew(input, timeZone);
        const [row] = await db
          .insert(schema.reminders)
          .values({ text: input.text, for: [...new Set(input.for)], date: input.date, time: input.time, askedBy: author, createdVia: input.createdVia, sourceMessage: key, createdAt: ctx.now, cron })
          .returning();
        if (row === undefined) throw new Error("insert failed");
        ctx.publish("backlog");
        return toReminder(row);
      }),

    /** CAP-10: open reminders on the days from `from` to `to`, by day and time. */
    reminders: readProcedure
      .input(zLocalDateRangeInput)
      .output(z.array(zReminder))
      .query(async ({ input }) => openReminders(and(gte(schema.reminders.date, input.from), lte(schema.reminders.date, input.to)))),

    getReminder: readProcedure.input(zIdInput).output(zReminder.nullable()).query(async ({ input }) => {
      const row = await db.query.reminders.findFirst({ where: eq(schema.reminders.id, input.id) });
      return row === undefined ? null : toReminder(row);
    }),

    /**
     * CAP-10: Done, because a person tapped it. HOU-177: only a person, or a job acting on the message they
     * sent (PRV-1), never the system or a job handling another message. Logged with who. GT-14: on a
     * repeating one, Done closes that occurrence only: it moves on to the next, still open. An occurrence
     * already past (a second tap, a retried job) is left as it is.
     */
    reminderDone: actorProcedure.input(zReminderDoneInput).output(zReminder).mutation(async ({ ctx, input }) => {
      const { by, reminder, open } = await tappedReminder(ctx.actor, input);
      if (!open) return reminder;
      const next = nextAfterDone(reminder, input.next, timeZone);
      const done = await setReminder(ctx, input.id, next === null ? { status: ReminderStatus.done, doneAt: ctx.now } : { date: next.date, time: next.time });
      logReminderChange("done", reminder, by, next);
      return done;
    }),

    /**
     * CAP-10: "Not now" (or "Later" on a message) moves an open reminder to another day; its time stays.
     * HOU-177: only for a person, as reminderDone. Logged with who.
     */
    moveReminder: actorProcedure.input(zReminderMoveInput).output(zReminder).mutation(async ({ ctx, input }) => {
      const { by, reminder, open } = await tappedReminder(ctx.actor, input);
      if (!open) return reminder;
      const moved = await setReminder(ctx, input.id, { date: input.date });
      logReminderChange("moved", reminder, by, { date: moved.date, time: moved.time });
      return moved;
    }),

    /** HOU-174: open reminders from a day on, by day and time: the ones a person could still change. */
    upcomingReminders: readProcedure
      .input(zUpcomingRemindersInput)
      .output(z.array(zReminder))
      .query(async ({ input }) => openReminders(gte(schema.reminders.date, input.from), input.closed === true)),

    /**
     * HOU-174: a new day or time for an open reminder, because a person asked (PRV-1). Logged with who
     * asked. A reminder already done, moved or cancelled is left as it is. GT-14: on a repeating one it
     * moves only its next occurrence; the ones after keep to its cron.
     */
    changeReminder: actorProcedure.input(zReminderChangeInput).output(zReminder).mutation(async ({ ctx, input }) => {
      const by = askingPerson(ctx.actor, input.sourceMessage);
      const reminder = toReminder(await reminderRow(input.id));
      if (reminder.status !== ReminderStatus.open) return reminder;
      const changed = await setReminder(ctx, input.id, { date: input.date, time: input.time });
      logReminderChange("retimed", reminder, by, { date: changed.date, time: changed.time });
      return changed;
    }),

    /**
     * HOU-174: cancel an open reminder because a person asked (PRV-1). Logged with who asked. GT-14: a
     * repeating one is cancelled whole: no occurrence of it comes again.
     */
    cancelReminder: actorProcedure.input(zReminderCancelInput).output(zReminder).mutation(async ({ ctx, input }) => {
      const by = askingPerson(ctx.actor, input.sourceMessage);
      const reminder = toReminder(await reminderRow(input.id));
      if (reminder.status !== ReminderStatus.open) return reminder;
      const cancelled = await setReminder(ctx, input.id, { status: ReminderStatus.cancelled });
      logReminderChange("cancelled", reminder, by, null);
      return cancelled;
    }),

    /** GT-14: open repeating reminders on or before `to`: the ones the reminders timer may need to move on. */
    repeatingReminders: readProcedure
      .input(zRepeatingRemindersInput)
      .output(z.array(zReminder))
      .query(async ({ input }) => openReminders(and(isNotNull(schema.reminders.cron), lte(schema.reminders.date, input.to)))),

    /**
     * GT-14: the reminders timer moves a repeating reminder on once its occurrence is over (the person
     * asked for it to repeat: PRV-1). Only from where it is now (`from`), so a retried step never moves it
     * twice, and only to a later one of its own times. A one-off, or one closed or moved meanwhile, is
     * left as it is (null).
     */
    advanceReminder: systemProcedure
      .input(zReminderAdvanceInput)
      .output(zReminder.nullable())
      .mutation(async ({ ctx, input }) => {
        const reminder = toReminder(await reminderRow(input.id));
        if (reminder.status !== ReminderStatus.open || reminder.cron === null || stamp(reminder) !== stamp(input.from)) return null;
        if (!isLaterCronTime(reminder, reminder.cron, input.to, timeZone)) forbid(`GT-14: ${input.to.date} ${input.to.time} is not one of this reminder's own times after ${reminder.date}`);
        const [row] = await db
          .update(schema.reminders)
          .set({ date: input.to.date, time: input.to.time })
          .where(and(eq(schema.reminders.id, input.id), eq(schema.reminders.status, ReminderStatus.open), eq(schema.reminders.date, input.from.date), input.from.time === null ? isNull(schema.reminders.time) : eq(schema.reminders.time, input.from.time)))
          .returning();
        if (row === undefined) return null;
        ctx.publish("backlog");
        return toReminder(row);
      }),

    /**
     * CAP-10: a reminder with no time stays on Today for the rest of its day; one still open after that
     * becomes a backlog item (CAP-1/CAP-2) with the same text, written by whoever asked for it.
     */
    remindersToBacklog: systemProcedure
      .input(zRemindersToBacklogInput)
      .output(z.array(zBacklogItem))
      .mutation(async ({ ctx, input }) => {
        const due = await db
          .select()
          .from(schema.reminders)
          // GT-14: a repeating one never goes to the Backlog; the reminders timer moves it on.
          .where(and(eq(schema.reminders.status, ReminderStatus.open), isNull(schema.reminders.time), isNull(schema.reminders.cron), lt(schema.reminders.date, input.today)));
        const moved: BacklogItem[] = [];
        for (const r of due) {
          const item = await db.transaction(async (tx) => {
            const [row] = await tx
              .insert(schema.items)
              .values({ text: r.text, tags: [], createdBy: r.askedBy, createdVia: r.createdVia, sourceMessage: `reminder:${r.id}`, createdAt: ctx.now })
              .returning();
            if (row === undefined) throw new Error("insert failed");
            await tx.update(schema.reminders).set({ status: ReminderStatus.moved, itemId: row.id }).where(eq(schema.reminders.id, r.id));
            return row;
          });
          moved.push(toItem(item));
        }
        if (due.length > 0) ctx.publish("backlog");
        return moved;
      }),

    /**
     * RTN-1: one routine a message asked for, as a draft for the person who sent it, at its position among
     * that message's (HOU-148: a retried job finds it again). As with a capture (PRV-1), a job may draft
     * it only from that person's own message.
     */
    draftRoutine: actorProcedure
      .input(zRoutineDraftInput)
      .output(zRoutine)
      .mutation(async ({ ctx, input }) => {
        const owner = actingPerson(ctx.actor);
        if (owner === null) forbid("PRV-1: a routine must be asked for by a person");
        if (ctx.actor.kind === ActorKind.agent && ctx.actor.message !== input.sourceMessage) forbid("PRV-1: a job can only draft routines from the message it is handling");
        const existing = await db.query.routines.findFirst({ where: and(eq(schema.routines.sourceMessage, input.sourceMessage), eq(schema.routines.position, input.index)) });
        if (existing !== undefined) return toRoutine(existing);
        const r = input.routine;
        // A new ask replaces any of this person's routines still waiting from an earlier one: only the
        // latest reading is waiting for a yes, and nothing unanswered is ever saved.
        const [row] = await db.transaction(async (tx) => {
          await tx
            .update(schema.routines)
            .set({ status: RoutineStatus.discarded })
            .where(and(eq(schema.routines.owner, owner), eq(schema.routines.status, RoutineStatus.draft), ne(schema.routines.sourceMessage, input.sourceMessage)));
          return tx
            .insert(schema.routines)
            .values({
              owner,
              title: r.title,
              timesPerWeek: r.timesPerWeek,
              minutes: r.minutes,
              conditions: [...new Set(r.conditions)],
              days: [...new Set(r.days)],
              createdVia: input.createdVia,
              sourceMessage: input.sourceMessage,
              position: input.index,
              createdAt: ctx.now,
            })
            .returning();
        });
        if (row === undefined) throw new Error("insert failed");
        ctx.publish("backlog");
        return toRoutine(row);
      }),

    /** RTN-3: every saved routine, for placing a week's sessions. */
    activeRoutines: readProcedure.output(z.array(zRoutine)).query(async () => (await db.select().from(schema.routines).where(eq(schema.routines.status, RoutineStatus.active)).orderBy(asc(schema.routines.savedAt), asc(schema.routines.position))).map(toRoutine)),

    /** RTN-3: the sessions of the weeks whose Monday is from `from` to `to`, of routines still saved, in time order. */
    routineSessions: readProcedure
      .input(zLocalDateRangeInput)
      .output(z.array(zRoutineSession))
      .query(async ({ input }) => {
        const rows = await db.query.routineSessions.findMany({
          where: and(gte(schema.routineSessions.week, input.from), lte(schema.routineSessions.week, input.to)),
          with: { routine: true },
          orderBy: [asc(schema.routineSessions.startsAt), asc(schema.routineSessions.decidedAt), asc(schema.routineSessions.id)],
        });
        return rows.filter((s) => s.routine.status === RoutineStatus.active).map((s) => toSession(s, s.routine));
      }),

    /** RTN-3: the week's sessions the morning timer placed for every saved routine without them yet. */
    placeSessions: systemProcedure
      .input(zPlaceSessionsInput)
      .output(zPlaceSessionsOutput)
      .mutation(async ({ ctx, input }) => placeSessions(ctx, input, null)),

    /** RTN-3: the next four weeks' sessions of routines a person just saved, placed by the job answering them. */
    placeOwnSessions: actorProcedure
      .input(zPlaceSessionsInput)
      .output(zPlaceSessionsOutput)
      .mutation(async ({ ctx, input }) => {
        const owner = actingPerson(ctx.actor);
        if (owner === null) forbid("PRV-1: a routine's sessions are placed for its owner");
        return placeSessions(ctx, input, owner);
      }),

    /**
     * RTN-4: the event the house made on its owner's calendar for a placed session. Kept once: a session
     * that already has its event keeps it, so a write repeated after a retry changes nothing.
     */
    sessionOnCalendar: systemProcedure.input(zSessionOnCalendarInput).mutation(async ({ input }) => {
      await db
        .update(schema.routineSessions)
        .set({ calendarEvent: input.calendarEvent })
        .where(and(eq(schema.routineSessions.id, input.session), eq(schema.routineSessions.status, RoutineSessionStatus.placed), isNull(schema.routineSessions.calendarEvent)));
    }),

    routines: readProcedure
      .input(zRoutineIdsInput)
      .output(z.array(zRoutine))
      .query(async ({ input }) => (await db.select().from(schema.routines).where(inArray(schema.routines.id, input.ids)).orderBy(asc(schema.routines.createdAt), asc(schema.routines.position))).map(toRoutine)),

    /**
     * RTN-1: their routines still waiting to be saved: the ones their latest ask since `since` (the start
     * of yesterday, waitingSince) drafted, in the order they said them. Read into the prompt so "yes" and "make it four
     * times a week" know what they are about.
     */
    pendingRoutines: readProcedure
      .input(zPendingRoutinesInput)
      .output(z.array(zRoutine))
      .query(async ({ input }) => {
        const drafts = await db
          .select()
          .from(schema.routines)
          .where(and(eq(schema.routines.owner, input.owner), eq(schema.routines.status, RoutineStatus.draft), gte(schema.routines.createdAt, new Date(input.since))))
          .orderBy(desc(schema.routines.createdAt), asc(schema.routines.position));
        // Two asks at once could both leave drafts: only the newest is the one read back last.
        const latest = drafts[0]?.sourceMessage;
        return drafts.filter((r) => r.sourceMessage === latest).map(toRoutine);
      }),

    /** RTN-1: a part of a routine changed because its owner said so. Only while it waits to be saved. */
    setRoutine: actorProcedure
      .input(zRoutineSetInput)
      .output(zRoutine)
      .mutation(async ({ ctx, input }) => {
        const [row] = await ownRoutines(ctx.actor, input.sourceMessage, [input.id]);
        if (row?.status !== RoutineStatus.draft) forbid("that routine isn't waiting to be saved");
        const { id, sourceMessage: _asked, ...parts } = input;
        const conditions = parts.conditions === undefined ? {} : { conditions: [...new Set(parts.conditions)] };
        const days = parts.days === undefined ? {} : { days: [...new Set(parts.days)] };
        const [updated] = await db
          .update(schema.routines)
          .set({ ...(parts.title === undefined ? {} : { title: parts.title.trim() }), ...(parts.timesPerWeek === undefined ? {} : { timesPerWeek: parts.timesPerWeek }), ...(parts.minutes === undefined ? {} : { minutes: parts.minutes }), ...conditions, ...days })
          .where(eq(schema.routines.id, id))
          .returning();
        if (updated === undefined) throw new Error("update failed");
        ctx.publish("backlog");
        return toRoutine(updated);
      }),

    /** RTN-1: its owner says yes to what the house understood. Only drafts change; a saved one stays saved. */
    saveRoutines: actorProcedure
      .input(zRoutineIdsInput)
      .output(z.array(zRoutine))
      .mutation(async ({ ctx, input }) => {
        await ownRoutines(ctx.actor, input.sourceMessage, input.ids);
        await db
          .update(schema.routines)
          .set({ status: RoutineStatus.active, savedAt: ctx.now })
          .where(and(inArray(schema.routines.id, input.ids), eq(schema.routines.status, RoutineStatus.draft)));
        ctx.publish("backlog");
        return (await db.select().from(schema.routines).where(inArray(schema.routines.id, input.ids)).orderBy(asc(schema.routines.position))).map(toRoutine);
      }),

    /** RTN-1: its owner says no to what the house understood, and nothing is saved. */
    discardRoutines: actorProcedure
      .input(zRoutineIdsInput)
      .output(z.array(zRoutine))
      .mutation(async ({ ctx, input }) => {
        await ownRoutines(ctx.actor, input.sourceMessage, input.ids);
        await db
          .update(schema.routines)
          .set({ status: RoutineStatus.discarded })
          .where(and(inArray(schema.routines.id, input.ids), eq(schema.routines.status, RoutineStatus.draft)));
        ctx.publish("backlog");
        return (await db.select().from(schema.routines).where(inArray(schema.routines.id, input.ids)).orderBy(asc(schema.routines.position))).map(toRoutine);
      }),

    /** PRV-7. */
    exportPerson: systemProcedure.input(zPersonInput).query(async ({ input }) => ({
      items: (await db.select().from(schema.items).where(eq(schema.items.createdBy, input.person))).map(toItem),
      notNows: await db.select().from(schema.notNows).where(eq(schema.notNows.person, input.person)),
      reminders: (await db.select().from(schema.reminders).where(eq(schema.reminders.askedBy, input.person))).map(toReminder),
      routines: (await db.select().from(schema.routines).where(eq(schema.routines.owner, input.person))).map(toRoutine),
      routineSessions: (await db.query.routineSessions.findMany({ with: { routine: true } })).filter((s) => s.routine.owner === input.person).map((s) => toSession(s, s.routine)),
    })),
    deletePerson: systemProcedure.input(zPersonInput).mutation(async ({ input }) => {
      await db.delete(schema.notNows).where(eq(schema.notNows.person, input.person));
      await db.delete(schema.reminders).where(eq(schema.reminders.askedBy, input.person));
      const routines = await db.select({ id: schema.routines.id }).from(schema.routines).where(eq(schema.routines.owner, input.person));
      if (routines.length > 0) await db.delete(schema.routineSessions).where(inArray(schema.routineSessions.routineId, routines.map((r) => r.id)));
      await db.delete(schema.routines).where(eq(schema.routines.owner, input.person));
      const mine = await db.select({ id: schema.items.id }).from(schema.items).where(eq(schema.items.createdBy, input.person));
      if (mine.length > 0) await db.delete(schema.items).where(and(inArray(schema.items.id, mine.map((m) => m.id))));
    }),
  });
}
