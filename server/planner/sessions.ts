/**
 * RTN-3: place a week's routine sessions. The rules give the allowed gaps and choose among them
 * (server/rules/sessions.ts); this gathers the facts they need and writes what they chose.
 */
import { type Block, BlockType, type CalendarEvent, Limits, type LocalDate, type Person, Placement, type PlaceSessionsInput, type PlaceSessionsOutput, Provenance, type Routine, RoutineCondition, type RoutineSession, RoutineSessionStatus, Section } from "@household/contracts";
import { nameOf } from "../rules/day.ts";
import { daysLeft, missingWords, placeRoutines, type Quiet, sessionClashes, type SessionSlot, sessionWhen, weekOf } from "../rules/sessions.ts";
import type { Runtime } from "../runtime.ts";
import { addLocalDays, clock, localDate, longDate, startOfLocalDay } from "../time.ts";
import { gatherFacts } from "./gather.ts";

export type WeekPlacement = { routine: Routine; week: LocalDate; placed: SessionSlot[]; missing: number };

/** How often a placing that clashed with another one meanwhile reads the week again and places afresh. */
const PLACE_TRIES = 3;

/** RTN-3: the Mondays of the weeks the next four weeks touch, this week first. */
export function weeksAhead(today: LocalDate): LocalDate[] {
  // limit: routineDaysAhead
  const last = weekOf(addLocalDays(today, Limits.routineDaysAhead.value - 1));
  const weeks: LocalDate[] = [];
  for (let w = weekOf(today); w <= last; w = addLocalDays(w, 7)) weeks.push(w);
  return weeks;
}

/**
 * RTN-3: sessions for the next four weeks, from `now`, for each of `routines` in each week it has none
 * yet. Run on a save and every morning, so the four weeks roll on and a routine keeps going until it is
 * paused or deleted. One that needs dry weather waits for its own week, when the forecast reaches it.
 */
export async function placeAhead(rt: Runtime, routines: readonly Routine[], now: Date, toldInChat: boolean, write: (input: PlaceSessionsInput) => Promise<PlaceSessionsOutput>): Promise<WeekPlacement[]> {
  const today = localDate(now, rt.timeZone);
  const out: WeekPlacement[] = [];
  for (const week of weeksAhead(today)) {
    const current = week === weekOf(today);
    const these = current ? routines : routines.filter((r) => !r.conditions.includes(RoutineCondition.dry));
    if (these.length === 0) continue;
    // This week failing fails the placing (nothing is written yet). A later week failing (a calendar read
    // down) is left for the next morning, which places it with what had no room said on Today; what was
    // placed stands, and the reply's "the next four weeks" is true again from that morning.
    if (current) out.push(...(await placeWeek(rt, these, week, now, toldInChat, write)));
    else {
      try {
        out.push(...(await placeWeek(rt, these, week, now, toldInChat, write)));
      } catch (error) {
        console.warn(JSON.stringify({ event: "routine-placing-week-failed", week, error: error instanceof Error ? error.message : String(error) }));
      }
    }
  }
  return out;
}

/**
 * RTN-3: one week's sessions (this week from `now` to Sunday, a later one all of it), for each of
 * `routines` that has none in it yet, in the order given; one owner's sessions never overlap. `write`
 * keeps them (the timer's or the job's own door); `toldInChat` when the reply says what had no room.
 * Returns what was written now: a routine another placing got to first is left out, and one that
 * clashed with it is placed afresh.
 */
export async function placeWeek(rt: Runtime, routines: readonly Routine[], week: LocalDate, now: Date, toldInChat: boolean, write: (input: PlaceSessionsInput) => Promise<PlaceSessionsOutput>): Promise<WeekPlacement[]> {
  for (let tries = 0; tries < PLACE_TRIES; tries++) {
    const placed = await placeOnce(rt, routines, week, now, toldInChat, write);
    if (placed !== null) return placed;
  }
  throw new Error("RTN-3: the week's sessions kept clashing with another placing");
}

async function placeOnce(rt: Runtime, routines: readonly Routine[], week: LocalDate, now: Date, toldInChat: boolean, write: (input: PlaceSessionsInput) => Promise<PlaceSessionsOutput>): Promise<WeekPlacement[] | null> {
  const api = rt.system("planner");
  const today = localDate(now, rt.timeZone);
  const current = week === weekOf(today);
  const existing = await api.backlog.routineSessions({ from: week, to: week });
  const done = new Set(existing.map((s) => s.routine));
  const todo = routines.filter((r) => !done.has(r.id));
  if (todo.length === 0) return [];
  const dates = daysLeft(week, today);
  const first = dates[0];
  if (first === undefined) return [];
  // A later week is read without the weather: its forecast isn't out yet (dry-weather routines wait for it).
  const facts = await gatherFacts(rt, first, dates.length, { weather: current });
  const from = current ? now : startOfLocalDay(week, rt.timeZone);
  const taken = existing.filter((s) => s.status === RoutineSessionStatus.placed && s.startsAt !== null && s.endsAt !== null).map((s) => ({ owner: s.owner, startsAt: s.startsAt ?? "", endsAt: s.endsAt ?? "" }));
  const quiet = new Map<string, Quiet>();
  for (const owner of new Set(todo.map((r) => r.owner))) quiet.set(owner, await api.household.personSettings({ person: owner }));
  const chosen = placeRoutines(facts, todo, (owner) => {
    const q = quiet.get(owner);
    if (q === undefined) throw new Error(`RTN-3: no settings for ${owner}`);
    return q;
  }, dates, from, taken);
  const written = await write({
    week,
    placed: chosen.flatMap((p) => p.placed.map((x) => ({ routine: p.routine.id, startsAt: x.startsAt, endsAt: x.endsAt }))),
    unplaced: chosen.filter((p) => p.missing > 0).map((p) => ({ routine: p.routine.id, count: p.missing })),
    toldInChat,
  });
  if (written.clashed) return null;
  // What was stored, not what was worked out. A routine another placing got to first (the morning timer,
  // just after a save) has its sessions read back, so the reply still says when.
  const missed = todo.some((r) => !written.sessions.some((x) => x.routine === r.id));
  const stored = missed ? await api.backlog.routineSessions({ from: week, to: week }) : [];
  return todo.flatMap((routine) => {
    const fresh = written.sessions.filter((x) => x.routine === routine.id);
    const mine = fresh.length > 0 ? fresh : stored.filter((x) => x.routine === routine.id);
    if (mine.length === 0) return [];
    const placed = mine.flatMap((x) => (x.status === RoutineSessionStatus.placed && x.startsAt !== null && x.endsAt !== null ? [{ date: localDate(new Date(x.startsAt), rt.timeZone), startsAt: x.startsAt, endsAt: x.endsAt }] : []));
    return [{ routine, week, placed, missing: mine.length - placed.length }];
  });
}

/**
 * RTN-4: `owner`'s own calendars the house reads: never the shared one, nor anyone else's. Sessions go
 * on it only when there is exactly one; with none, or two (a work one, say), they stay in the app.
 */
export const ownCalendars = (rt: Runtime, owner: string): string[] => rt.ports.calendar.calendars.filter((c) => c.owner === owner).map((c) => c.calendarId);

/** "this week", "next week", "the week of 21 December". */
export function weekWords(week: LocalDate, today: LocalDate): string {
  const now = weekOf(today);
  if (week === now) return "this week";
  if (week === addLocalDays(now, 7)) return "next week";
  return `the week of ${longDate(week).replace(/^\w+ /, "")}`;
}

const andList = (xs: readonly string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1) ?? ""}`);

/**
 * RTN-3: what was placed, for the reply to whoever saved the routines, and what had no room (said this
 * once): "Placed in your free time: today at 18:00 and Saturday at 10:00. No room for it a third time
 * this week, so it isn't on." With several routines, each is named: "Bike on Wednesday at 18:00; …".
 * Later weeks are said in a sentence: they are on Week and the calendar, and any week short of room is named.
 */
export function placedWords(placements: readonly WeekPlacement[], today: LocalDate, timeZone: string, onCalendar = true): string {
  const thisWeek = placements.filter((p) => p.week === weekOf(today));
  const later = placements.filter((p) => p.week > weekOf(today));
  const several = new Set(placements.map((p) => p.routine.id)).size > 1;
  const times = thisWeek.filter((p) => p.placed.length > 0).map((p) => `${several ? `${p.routine.title} ` : ""}${andList(p.placed.map((x) => sessionWhen(x.startsAt, today, timeZone)))}`);
  const placed = times.length === 0 ? [] : [`Placed in your free time: ${times.join("; ")}.`];
  const short = thisWeek.filter((p) => p.missing > 0);
  // MOM-9: what had no room is one sentence however many routines it was, so the reply is never cut.
  const missing = short.length === 0 ? [] : [short.length === 1 ? noRoom(short[0], several) : `No room this week for ${andList(short.map((p) => `${p.routine.title}${p.placed.length === 0 ? "" : ` ${missingWords(p.placed.length, p.missing)}`}`))}, so those aren't on.`];
  const titles = (ps: readonly WeekPlacement[]) => [...new Set(ps.map((p) => p.routine.title))];
  const goingOn = titles(later.filter((p) => p.placed.length > 0));
  const also = thisWeek.some((p) => p.placed.length > 0) ? " also" : "";
  // RTN-4: an owner with no calendar of their own the house writes to keeps them on Today and Week only.
  const where = onCalendar ? "your Week and calendar" : "your Week";
  // With some routines waiting on the weather, the sentence names the ones that are on ahead.
  const ahead = goingOn.length === 0 ? [] : goingOn.length === titles(placements).length ? [`They're${also} on ${where} for the next four weeks, and keep going after that.`] : [`${andList(goingOn)} ${goingOn.length === 1 ? "is" : "are"}${also} on ${where} for the next four weeks, and keep${goingOn.length === 1 ? "s" : ""} going after that.`];
  const dry = titles(placements.filter((p) => p.routine.conditions.includes(RoutineCondition.dry)));
  const waits = dry.length === 0 ? [] : [`${andList(dry)} ${dry.length === 1 ? "needs" : "need"} dry weather, so each week of ${dry.length === 1 ? "it" : "them"} is placed that Monday morning, once the forecast reaches it.`];
  const laterShort = [...new Set(later.filter((p) => p.missing > 0).map((p) => p.routine.id))].map((id) => {
    const mine = later.filter((p) => p.routine.id === id && p.missing > 0);
    return `${mine[0]?.routine.title ?? ""} in ${andList(mine.map((p) => weekWords(p.week, today)))}`;
  });
  const laterMissing = laterShort.length === 0 ? [] : [`Some later weeks are short of room, so not every session is on: ${andList(laterShort)}.`];
  return [...placed, ...missing, ...ahead, ...laterMissing, ...waits].join(" ");
}

function noRoom(p: WeekPlacement | undefined, several: boolean): string {
  if (p === undefined) return "";
  const it = several ? p.routine.title : "it";
  const more = p.placed.length === 0 ? "" : ` ${missingWords(p.placed.length, p.missing)}`;
  return `No room for ${it}${more} this week, so ${p.missing === 1 || p.placed.length === 0 ? "it isn't" : "they aren't"} on.`;
}

/** RTN-3: the weeks a run of days from `from` to `to` touches, as `routineSessions` reads them. */
export function sessionWeeks(from: LocalDate, to: LocalDate): { from: LocalDate; to: LocalDate } {
  return { from: weekOf(from), to: weekOf(to) };
}

const MINUTE = 60_000;

/** RTN-3 / RTN-4: "Tom's routine · 60 min": under a session on Today and Week, and on its calendar event. */
export function sessionDetail(s: RoutineSession, people: readonly Person[]): string {
  const minutes = Math.round((new Date(s.endsAt ?? "").getTime() - new Date(s.startsAt ?? "").getTime()) / MINUTE);
  return `${nameOf(people, s.owner)}'s routine · ${minutes} min`;
}

/**
 * RTN-3: a day's routine sessions, as events at their time; none on a slow, sick or away day (`dayOff`),
 * even one placed before the day became one. On Today, also what had no room this week, said once and
 * only to `person` whose routine it is: on the day the morning's placing found it (a save in the chat
 * said so in its reply instead).
 */
export function sessionBlocks(sessions: readonly RoutineSession[], day: { date: LocalDate; today: LocalDate; dayOff: boolean; events: readonly CalendarEvent[] }, people: readonly Person[], person: string, timeZone: string): Block[] {
  const { date, today } = day;
  const placed: Block[] = sessions
    .filter((s) => !day.dayOff && s.status === RoutineSessionStatus.placed && s.startsAt !== null && s.endsAt !== null && localDate(new Date(s.startsAt), timeZone) === date && !sessionClashes(s, day.events))
    .map((s) => ({
      id: `routine-session:${s.id}`,
      type: BlockType.event,
      section: Section.later,
      placement: Placement.main,
      reason: `${nameOf(people, s.owner)}'s routine, placed by the house in their free time`,
      provenance: Provenance.planner,
      time: clock(s.startsAt ?? "", timeZone),
      title: s.title,
      detail: sessionDetail(s, people),
      ref: `routine-session:${s.id}`,
    }));
  if (date !== today) return placed;
  const unplaced = sessions.filter((s) => s.status === RoutineSessionStatus.unplaced && s.owner === person && !s.toldInChat && localDate(new Date(s.decidedAt), timeZone) === today);
  // One notice per routine and week, by name then week: they were decided at the same moment, so their order is the reader's.
  const keys = [...new Set(unplaced.toSorted((a, b) => a.title.localeCompare(b.title) || a.week.localeCompare(b.week)).map((s) => `${s.routine}|${s.week}`))];
  const notices: Block[] = keys.flatMap((key) => {
    const [routine = "", week = ""] = key.split("|");
    const mine = unplaced.filter((s) => s.routine === routine && s.week === week);
    const first = mine[0];
    if (first === undefined) return [];
    const name = nameOf(people, first.owner);
    const when = weekWords(first.week, today);
    return [
      {
        id: `routine-unplaced:${routine}:${first.week}`,
        type: BlockType.event,
        section: Section.later,
        placement: Placement.main,
        reason: `The rules found no free time for it ${when} in ${name}'s calendar, quiet hours and its conditions`,
        provenance: Provenance.planner,
        time: null,
        title: `No room for ${first.title} ${when}`,
        detail: `${mine.length === 1 ? "One session" : `${mine.length} sessions`} of ${name}'s routine ${mine.length === 1 ? "isn't" : "aren't"} on ${when}.`,
        ref: `routine-unplaced:${routine}:${week}`,
      },
    ];
  });
  return [...placed, ...notices];
}

const timeOf = (b: Block): string | null => (b.type === BlockType.event || b.type === BlockType.reminder ? b.time : null);

/**
 * RTN-3: a day's blocks with its routine sessions among them in time order: each goes before the first
 * timed thing in its section that is later, else after the section's last block (or, with no such
 * section, where `fallback` puts it).
 */
export function withSessions(blocks: readonly Block[], sessions: readonly Block[], fallback: (blocks: readonly Block[], extra: readonly Block[]) => Block[]): Block[] {
  let out = [...blocks];
  const rest: Block[] = [];
  for (const s of sessions) {
    const time = timeOf(s);
    const inSection = out.flatMap((b, i) => (b.section === s.section ? [i] : []));
    const last = inSection.at(-1);
    if (last === undefined) {
      rest.push(s);
      continue;
    }
    const later = inSection.find((i) => {
      const b = out[i];
      const t = b === undefined ? null : timeOf(b);
      return time !== null && t !== null && t > time;
    });
    const at = later ?? last + 1;
    out = [...out.slice(0, at), s, ...out.slice(at)];
  }
  return rest.length === 0 ? out : fallback(out, rest);
}
