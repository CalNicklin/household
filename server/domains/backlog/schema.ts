import { BacklogStatus, BacklogTag, Channel, ReminderStatus, RoutineCondition, RoutineSessionStatus, RoutineStatus, Weekday } from "@household/contracts";
import { relations } from "drizzle-orm";
import { boolean, date, integer, pgTable, text, unique } from "drizzle-orm/pg-core";
import { at, createdAt, id, values } from "../../db/columns.ts";

/** CAP-2: no due date, no priority. Only tags, and (HOU-178) the moment its own words say it is needed by. */
export const items = pgTable("items", {
  id: id(),
  text: text("text").notNull(),
  tags: text("tags", { enum: values(BacklogTag) }).array().notNull().default([]),
  confirmedTags: boolean("confirmed_tags").notNull().default(false),
  neededBy: at("needed_by"),
  status: text("status", { enum: values(BacklogStatus) }).notNull().default(BacklogStatus.active),
  notNowCount: integer("not_now_count").notNull().default(0),
  createdBy: text("created_by").notNull(),
  createdVia: text("created_via", { enum: values(Channel) }).notNull(),
  sourceMessage: text("source_message").notNull(),
  createdAt: createdAt(),
  doneAt: at("done_at"),
});

/** Every "not now" against an item, for CAP-5. */
export const notNows = pgTable("not_nows", {
  id: id(),
  itemId: text("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  person: text("person").notNull(),
  createdAt: createdAt(),
});

/**
 * CAP-10: a reminder one of us asked for. With no time, one left open at the end of its day becomes a
 * backlog item (`itemId`) with the same text and author. GT-14: one with a `cron` repeats; its `date`
 * and `time` are its next occurrence, and it stays open until it is cancelled.
 */
export const reminders = pgTable("reminders", {
  id: id(),
  text: text("text").notNull(),
  for: text("for").array().notNull(),
  date: date("date").notNull(),
  time: text("time"),
  askedBy: text("asked_by").notNull(),
  createdVia: text("created_via", { enum: values(Channel) }).notNull(),
  sourceMessage: text("source_message").notNull().unique(),
  status: text("status", { enum: values(ReminderStatus) }).notNull().default(ReminderStatus.open),
  itemId: text("item_id").references(() => items.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  doneAt: at("done_at"),
  /** GT-14: a standard five-field cron in the house's time zone; null for a one-off. */
  cron: text("cron"),
});

export const remindersRelations = relations(reminders, ({ one }) => ({
  item: one(items, { fields: [reminders.itemId], references: [items.id] }),
}));

export const itemsRelations = relations(items, ({ many }) => ({ notNows: many(notNows) }));
export const notNowsRelations = relations(notNows, ({ one }) => ({
  item: one(items, { fields: [notNows.itemId], references: [items.id] }),
}));

/**
 * RTN-1: something one of us does regularly for ourselves. Drafted by a job only from its owner's own
 * message (PRV-1), one row per routine at its position in that message, and saved only by its owner.
 */
export const routines = pgTable(
  "routines",
  {
    id: id(),
    owner: text("owner").notNull(),
    title: text("title").notNull(),
    timesPerWeek: integer("times_per_week").notNull(),
    minutes: integer("minutes").notNull(),
    conditions: text("conditions", { enum: values(RoutineCondition) }).array().notNull().default([]),
    /** The days of the week it may go on; empty is any day. */
    days: text("days", { enum: values(Weekday) }).array().notNull().default([]),
    status: text("status", { enum: values(RoutineStatus) }).notNull().default(RoutineStatus.draft),
    createdVia: text("created_via", { enum: values(Channel) }).notNull(),
    sourceMessage: text("source_message").notNull(),
    position: integer("position").notNull(),
    createdAt: createdAt(),
    savedAt: at("saved_at"),
  },
  (t) => [unique("routines_source_position").on(t.sourceMessage, t.position)],
);

/**
 * RTN-3: a routine's sessions for one week (`week` is its Monday), placed by the rules in its owner's
 * free time. One with no room that week has no time, and is said once (`toldInChat`, or on Today).
 */
export const routineSessions = pgTable("routine_sessions", {
  id: id(),
  routineId: text("routine_id")
    .notNull()
    .references(() => routines.id),
  week: date("week").notNull(),
  status: text("status", { enum: values(RoutineSessionStatus) }).notNull(),
  startsAt: at("starts_at"),
  endsAt: at("ends_at"),
  toldInChat: boolean("told_in_chat").notNull(),
  decidedAt: at("decided_at").notNull(),
  /** RTN-4: the event the house made for it on its owner's calendar (`calendarId/eventId`). */
  calendarEvent: text("calendar_event"),
});

export const routinesRelations = relations(routines, ({ many }) => ({ sessions: many(routineSessions) }));
export const routineSessionsRelations = relations(routineSessions, ({ one }) => ({
  routine: one(routines, { fields: [routineSessions.routineId], references: [routines.id] }),
}));
