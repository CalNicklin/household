import {
  ActorKind,
  type BacklogItem,
  BacklogStatus,
  DeletedThing,
  Limits,
  type Reminder,
  ReminderStatus,
  type Routine,
  RoutineStatus,
  zBacklogCreateInput,
  zBacklogDoneInput,
  zBacklogItem,
  zBacklogSetTagsInput,
  zIdInput,
  zLocalDateRangeInput,
  zPendingRoutinesInput,
  zPersonInput,
  zReminder,
  zReminderCancelInput,
  zReminderChangeInput,
  zReminderDoneInput,
  zReminderMoveInput,
  zRemindersToBacklogInput,
  zRemindInput,
  zRoutine,
  zRoutineDraftInput,
  zRoutineIdsInput,
  zRoutineSetInput,
  zUpcomingRemindersInput,
} from "@household/contracts";
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, ne, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { DomainDb } from "../../db/index.ts";
import { iso } from "../../db/map.ts";
import { actingPerson, type Actor, actorProcedure, forbid, logDeleted, personProcedure, readProcedure, router, systemProcedure } from "../../trpc.ts";
import * as schema from "./schema.ts";

export type BacklogDb = DomainDb<typeof schema>;

const toItem = (r: typeof schema.items.$inferSelect): BacklogItem => ({
  id: r.id,
  text: r.text,
  tags: r.tags,
  confirmedTags: r.confirmedTags,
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
});

const toRoutine = (r: typeof schema.routines.$inferSelect): Routine => ({
  id: r.id,
  owner: r.owner,
  title: r.title,
  timesPerWeek: r.timesPerWeek,
  minutes: r.minutes,
  conditions: r.conditions,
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

/** HOU-174: only a person, or a job acting on the message that person sent, may change or cancel a reminder. */
function askingPerson(actor: Actor, sourceMessage: string, thing = "a reminder"): string {
  const person = actingPerson(actor);
  if (person === null) forbid(`PRV-1: only a person can change ${thing}`);
  if (actor.kind === ActorKind.agent && actor.message !== sourceMessage) forbid(`PRV-1: a job can only change ${thing} from the message it is handling`);
  return person;
}

export function backlogRouter(db: BacklogDb) {
  const reminderRow = async (id: string) => {
    const row = await db.query.reminders.findFirst({ where: eq(schema.reminders.id, id) });
    if (row === undefined) forbid(`no reminder ${id}`);
    return row;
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
          .values({ text: input.text, tags: [...new Set(input.tags)], createdBy: author, createdVia: input.createdVia, sourceMessage: key, createdAt: ctx.now })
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
        const [row] = await db
          .insert(schema.reminders)
          .values({ text: input.text, for: [...new Set(input.for)], date: input.date, time: input.time, askedBy: author, createdVia: input.createdVia, sourceMessage: key, createdAt: ctx.now })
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
     * sent (PRV-1), never the system or a job handling another message. Logged with who.
     */
    reminderDone: actorProcedure.input(zReminderDoneInput).output(zReminder).mutation(async ({ ctx, input }) => {
      const by = askingPerson(ctx.actor, input.sourceMessage);
      const reminder = toReminder(await reminderRow(input.id));
      if (reminder.status !== ReminderStatus.open) return reminder;
      const done = await setReminder(ctx, input.id, { status: ReminderStatus.done, doneAt: ctx.now });
      logReminderChange("done", reminder, by, null);
      return done;
    }),

    /**
     * CAP-10: "Not now" (or "Later" on a message) moves an open reminder to another day; its time stays.
     * HOU-177: only for a person, as reminderDone. Logged with who.
     */
    moveReminder: actorProcedure.input(zReminderMoveInput).output(zReminder).mutation(async ({ ctx, input }) => {
      const by = askingPerson(ctx.actor, input.sourceMessage);
      const reminder = toReminder(await reminderRow(input.id));
      if (reminder.status !== ReminderStatus.open) return reminder;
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
     * asked. A reminder already done, moved or cancelled is left as it is.
     */
    changeReminder: actorProcedure.input(zReminderChangeInput).output(zReminder).mutation(async ({ ctx, input }) => {
      const by = askingPerson(ctx.actor, input.sourceMessage);
      const reminder = toReminder(await reminderRow(input.id));
      if (reminder.status !== ReminderStatus.open) return reminder;
      const changed = await setReminder(ctx, input.id, { date: input.date, time: input.time });
      logReminderChange("retimed", reminder, by, { date: changed.date, time: changed.time });
      return changed;
    }),

    /** HOU-174: cancel an open reminder because a person asked (PRV-1). Logged with who asked. */
    cancelReminder: actorProcedure.input(zReminderCancelInput).output(zReminder).mutation(async ({ ctx, input }) => {
      const by = askingPerson(ctx.actor, input.sourceMessage);
      const reminder = toReminder(await reminderRow(input.id));
      if (reminder.status !== ReminderStatus.open) return reminder;
      const cancelled = await setReminder(ctx, input.id, { status: ReminderStatus.cancelled });
      logReminderChange("cancelled", reminder, by, null);
      return cancelled;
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
          .where(and(eq(schema.reminders.status, ReminderStatus.open), isNull(schema.reminders.time), lt(schema.reminders.date, input.today)));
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
     * RTN-1: the routines one message asked for, as drafts for the person who sent it. As with a capture
     * (PRV-1), a job may draft them only from that person's own message; a retried job finds them again.
     */
    draftRoutines: actorProcedure
      .input(zRoutineDraftInput)
      .output(z.array(zRoutine))
      .mutation(async ({ ctx, input }) => {
        const owner = actingPerson(ctx.actor);
        if (owner === null) forbid("PRV-1: a routine must be asked for by a person");
        if (ctx.actor.kind === ActorKind.agent && ctx.actor.message !== input.sourceMessage) forbid("PRV-1: a job can only draft routines from the message it is handling");
        const existing = await db.select().from(schema.routines).where(eq(schema.routines.sourceMessage, input.sourceMessage)).orderBy(asc(schema.routines.position));
        if (existing.length > 0) return existing.map(toRoutine);
        // A new ask replaces any of this person's routines still waiting from an earlier one: only the
        // latest reading is waiting for a yes, and nothing unanswered is ever saved.
        const rows = await db.transaction(async (tx) => {
          await tx
            .update(schema.routines)
            .set({ status: RoutineStatus.discarded })
            .where(and(eq(schema.routines.owner, owner), eq(schema.routines.status, RoutineStatus.draft)));
          return tx
          .insert(schema.routines)
          .values(
            input.routines.map((r, position) => ({
              owner,
              title: r.title,
              timesPerWeek: r.timesPerWeek,
              minutes: r.minutes,
              conditions: [...new Set(r.conditions)],
              createdVia: input.createdVia,
              sourceMessage: input.sourceMessage,
              position,
              createdAt: ctx.now,
            })),
          )
          .returning();
        });
        ctx.publish("backlog");
        return rows.sort((a, b) => a.position - b.position).map(toRoutine);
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
        const [updated] = await db
          .update(schema.routines)
          .set({ ...(parts.title === undefined ? {} : { title: parts.title.trim() }), ...(parts.timesPerWeek === undefined ? {} : { timesPerWeek: parts.timesPerWeek }), ...(parts.minutes === undefined ? {} : { minutes: parts.minutes }), ...conditions })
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
    })),
    deletePerson: systemProcedure.input(zPersonInput).mutation(async ({ input }) => {
      await db.delete(schema.notNows).where(eq(schema.notNows.person, input.person));
      await db.delete(schema.reminders).where(eq(schema.reminders.askedBy, input.person));
      await db.delete(schema.routines).where(eq(schema.routines.owner, input.person));
      const mine = await db.select({ id: schema.items.id }).from(schema.items).where(eq(schema.items.createdBy, input.person));
      if (mine.length > 0) await db.delete(schema.items).where(and(inArray(schema.items.id, mine.map((m) => m.id))));
    }),
  });
}
