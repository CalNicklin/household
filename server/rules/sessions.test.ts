import { type Block, BlockType, type CalendarEvent, Channel, type HourlyForecast, type LocalDate, ModeKind, PersonRole, Placement, Provenance, type Routine, RoutineCondition, RoutineStatus, Section, Weekday } from "@household/contracts";
import { describe, expect, test } from "vitest";
import { placedWords, weeksAhead, weekWords, withSessions } from "../planner/sessions.ts";
import { atLocal, clock, localDate, localHour, weekdayOf } from "../time.ts";
import type { HouseFacts } from "./day.ts";
import { allowedSessionGaps, chooseSessions, daysLeft, placeRoutines, sessionClashes, type SessionSlot, weekOf } from "./sessions.ts";

const TZ = "Europe/London";
const MON = "2026-11-02";
const WEEK = daysLeft(MON, MON);
const QUIET = { quietStartHour: 21, quietEndHour: 7 };
const at = (date: LocalDate, hour: number, minute = 0) => atLocal(date, hour, minute, TZ);

const routine = (over: Partial<Routine> = {}): Routine => ({
  id: "r1",
  owner: "tom",
  title: "Bike ride",
  timesPerWeek: 3,
  minutes: 30,
  conditions: [],
  days: [],
  status: RoutineStatus.active,
  createdVia: Channel.app,
  sourceMessage: "m1",
  createdAt: at(MON, 6).toISOString(),
  ...over,
});

const event = (title: string, start: Date, end: Date, attendees: string[]): CalendarEvent => ({
  id: title,
  externalId: title,
  title,
  start: start.toISOString(),
  end: end.toISOString(),
  allDay: false,
  attendees,
  away: [],
  work: false,
  soloWithKids: null,
  calendars: attendees,
});

const dryUntil = (date: LocalDate, hour: number): HourlyForecast[] => Array.from({ length: 24 }, (_, h) => ({ hour: `${date}T${String(h).padStart(2, "0")}:00`, precipitationProbability: h < hour ? 5 : 90, temperatureC: 9 }));

const facts = (over: Partial<HouseFacts> = {}): HouseFacts => ({
  timeZone: TZ,
  latitude: 51.5,
  longitude: -0.12,
  people: [
    { id: "tom", name: "Tom", role: PersonRole.adult, nurseryDays: [] },
    { id: "priya", name: "Priya", role: PersonRole.adult, nurseryDays: [] },
  ],
  events: [],
  rules: [],
  nurseryTerms: [],
  nurseryEvents: [],
  sitters: [],
  sitterBookings: [],
  arrivals: [],
  modes: [],
  forecast: {},
  ...over,
});

const day = (g: SessionSlot) => weekdayOf(g.date);
const ev = (id: string, section: Section, clockTime: string | null): Block => ({ id, type: BlockType.event, section, placement: Placement.main, reason: "", provenance: Provenance.calendar, time: clockTime, title: id, detail: "", ref: id });
const ids = (blocks: Block[]) => blocks.map((b) => b.id);
const append = (blocks: readonly Block[], extra: readonly Block[]) => [...blocks, ...extra];
const time = (iso: string) => clock(iso, TZ);
const slot = (date: LocalDate, hour: number): SessionSlot => ({ date, startsAt: at(date, hour).toISOString(), endsAt: at(date, hour + 1).toISOString() });

describe("RTN-3: a routine's sessions go only where the rules allow, spread over the week", () => {
  test("[RTN-3] a week is Monday to Sunday, and only the days not over yet are placed", () => {
    expect(weekOf("2026-11-05")).toBe(MON);
    expect(weekOf("2026-11-08")).toBe(MON);
    expect(daysLeft(MON, "2026-11-06")).toEqual(["2026-11-06", "2026-11-07", "2026-11-08"]);
  });

  test("[RTN-3] three times a week in a free week: Tuesday, Thursday and Saturday, after work on weekdays and mid-morning at the weekend", () => {
    const gaps = allowedSessionGaps(facts(), routine(), QUIET, WEEK, at(MON, 5, 30), []);
    const { chosen, missing } = chooseSessions(gaps, 3, TZ);
    expect(missing).toBe(0);
    expect(chosen.map((c) => [day(c), time(c.startsAt), time(c.endsAt)])).toEqual([
      ["tue", "18:00", "18:30"],
      ["thu", "18:00", "18:30"],
      ["sat", "10:00", "10:30"],
    ]);
  });

  test("[RTN-3] never on top of something in its owner's calendar; someone else's events don't matter", () => {
    const tue = "2026-11-03";
    const busy = facts({ events: [event("Football", at(tue, 18), at(tue, 20), ["tom"]), event("Book club", at("2026-11-05", 18), at("2026-11-05", 21), ["priya"])] });
    const gaps = allowedSessionGaps(busy, routine({ minutes: 60 }), QUIET, WEEK, at(MON, 5, 30), []);
    expect(gaps.filter((g) => g.date === tue && new Date(g.startsAt) < at(tue, 20) && new Date(g.endsAt) > at(tue, 18))).toEqual([]);
    const { chosen } = chooseSessions(gaps, 3, TZ);
    expect(chosen.map((c) => [day(c), time(c.startsAt)])).toEqual([
      ["tue", "20:00"],
      ["thu", "18:00"],
      ["sat", "10:00"],
    ]);
  });

  test("[RTN-3] never on a slow, sick or away day", () => {
    for (const mode of [ModeKind.slow, ModeKind.sick, ModeKind.away]) {
      const set = { id: mode, mode, setBy: "tom", setAt: at(MON, 6).toISOString(), startsAt: at("2026-11-03", 0).toISOString(), endsAt: at("2026-11-04", 0).toISOString() };
      const gaps = allowedSessionGaps(facts({ modes: [set] }), routine(), QUIET, WEEK, at(MON, 5, 30), []);
      expect(gaps.some((g) => g.date === "2026-11-03"), mode).toBe(false);
      expect(gaps.some((g) => g.date === "2026-11-04"), mode).toBe(true);
    }
  });

  test("[RTN-3] never in its owner's quiet hours", () => {
    const gaps = allowedSessionGaps(facts(), routine({ minutes: 60 }), { quietStartHour: 20, quietEndHour: 8 }, WEEK, at(MON, 5, 30), []);
    expect(gaps.length).toBeGreaterThan(0);
    for (const g of gaps) {
      expect(localHour(new Date(g.startsAt), TZ)).toBeGreaterThanOrEqual(8);
      expect(new Date(g.endsAt) <= at(g.date, 20)).toBe(true);
    }
  });

  test("[RTN-3] only where its conditions hold: daylight, dry, mornings, evenings, weekdays, weekends", () => {
    const from = at(MON, 5, 30);
    const daylight = allowedSessionGaps(facts(), routine({ minutes: 120, conditions: [RoutineCondition.daylight] }), QUIET, WEEK, from, []);
    expect(daylight.length).toBeGreaterThan(0);
    expect(daylight.every((g) => localHour(new Date(g.startsAt), TZ) >= 7 && new Date(g.endsAt) <= at(g.date, 16, 45))).toBe(true);

    const wet = Object.fromEntries(WEEK.map((d) => [d, dryUntil(d, d === "2026-11-04" ? 11 : 0)]));
    const dry = allowedSessionGaps(facts({ forecast: wet }), routine({ conditions: [RoutineCondition.dry] }), QUIET, WEEK, from, []);
    expect(new Set(dry.map((g) => g.date))).toEqual(new Set(["2026-11-04"]));
    expect(dry.every((g) => new Date(g.endsAt) <= at("2026-11-04", 11))).toBe(true);
    // No forecast is not known to be dry, so nothing goes there.
    expect(allowedSessionGaps(facts(), routine({ conditions: [RoutineCondition.dry] }), QUIET, WEEK, from, [])).toEqual([]);

    const mornings = allowedSessionGaps(facts(), routine({ conditions: [RoutineCondition.mornings] }), QUIET, WEEK, from, []);
    expect(mornings.every((g) => new Date(g.endsAt) <= at(g.date, 12))).toBe(true);
    const evenings = allowedSessionGaps(facts(), routine({ conditions: [RoutineCondition.evenings] }), QUIET, WEEK, from, []);
    expect(evenings.every((g) => new Date(g.startsAt) >= at(g.date, 17))).toBe(true);
    const weekdays = allowedSessionGaps(facts(), routine({ conditions: [RoutineCondition.weekdays] }), QUIET, WEEK, from, []);
    expect(new Set(weekdays.map(day))).toEqual(new Set(["mon", "tue", "wed", "thu", "fri"]));
    const weekends = allowedSessionGaps(facts(), routine({ conditions: [RoutineCondition.weekends] }), QUIET, WEEK, from, []);
    expect(new Set(weekends.map(day))).toEqual(new Set(["sat", "sun"]));
  });

  test("[RTN-3] Cal's own plan: a week's routines spread over the week, never piled onto one day", () => {
    const from = at(MON, 5, 30);
    const plan = [
      routine({ id: "workout", title: "Workout", timesPerWeek: 3, minutes: 40 }),
      routine({ id: "mtb", title: "MTB", timesPerWeek: 2, minutes: 90, days: [Weekday.mon, Weekday.wed, Weekday.fri, Weekday.sat, Weekday.sun] }),
      routine({ id: "working-in", title: "Working in", timesPerWeek: 7, minutes: 30 }),
      routine({ id: "walks", title: "Family walks", timesPerWeek: 1 }),
      routine({ id: "run", title: "Run", timesPerWeek: 1 }),
      routine({ id: "fingerboard", title: "Fingerboard", timesPerWeek: 1 }),
    ];
    const placed = placeRoutines(facts(), plan, () => QUIET, WEEK, from, []);
    // In the order given, each with all its sessions.
    expect(placed.map((p) => [p.routine.id, p.placed.length, p.missing])).toEqual([
      ["workout", 3, 0],
      ["mtb", 2, 0],
      ["working-in", 7, 0],
      ["walks", 1, 0],
      ["run", 1, 0],
      ["fingerboard", 1, 0],
    ]);
    const perDay = new Map<string, number>();
    for (const p of placed) for (const g of p.placed) perDay.set(day(g), (perDay.get(day(g)) ?? 0) + 1);
    // Fifteen sessions over seven days: every day used, none with more than three.
    expect(perDay.size).toBe(7);
    expect(Math.max(...perDay.values())).toBeLessThanOrEqual(3);
    // The three once-a-week routines are on three different days; MTB never on a Tuesday or Thursday.
    expect(new Set(placed.slice(3).map((p) => day(p.placed[0] ?? { date: MON, startsAt: "", endsAt: "" }))).size).toBe(3);
    expect(placed[1]?.placed.map(day).some((d) => d === "tue" || d === "thu")).toBe(false);
    // Never two of one person's sessions at once.
    const spans = placed.flatMap((p) => p.placed).toSorted((a, b) => a.startsAt.localeCompare(b.startsAt));
    expect(spans.every((g, i) => i === 0 || (spans[i - 1]?.endsAt ?? "") <= g.startsAt)).toBe(true);
  });

  test("[RTN-3][RTN-1] only on the days it may go on: 'I can't do MTB on tue or Thursdays' leaves Tuesday and Thursday free", () => {
    const from = at(MON, 5, 30);
    const mtb = routine({ title: "MTB", timesPerWeek: 2, minutes: 90, days: [Weekday.mon, Weekday.wed, Weekday.fri, Weekday.sat, Weekday.sun] });
    const gaps = allowedSessionGaps(facts(), mtb, QUIET, WEEK, from, []);
    expect(new Set(gaps.map(day))).toEqual(new Set(["mon", "wed", "fri", "sat", "sun"]));
    const { chosen } = chooseSessions(gaps, 2, TZ);
    expect(chosen.map(day).some((d) => d === "tue" || d === "thu")).toBe(false);
    expect(chosen).toHaveLength(2);
  });

  test("[RTN-3] not before now, and never on top of its owner's sessions already placed", () => {
    const now = at("2026-11-06", 18, 10);
    const taken = [{ startsAt: at("2026-11-07", 10).toISOString(), endsAt: at("2026-11-07", 11).toISOString() }];
    const gaps = allowedSessionGaps(facts(), routine(), QUIET, daysLeft(MON, localDate(now, TZ)), now, taken);
    expect(gaps.every((g) => new Date(g.startsAt) >= now)).toBe(true);
    expect(gaps.some((g) => g.date === "2026-11-07" && new Date(g.startsAt) < at("2026-11-07", 11) && new Date(g.endsAt) > at("2026-11-07", 10))).toBe(false);
    expect(chooseSessions(gaps, 3, TZ).chosen.map((c) => [day(c), time(c.startsAt)])).toEqual([
      ["fri", "18:30"],
      ["sat", "11:00"],
      ["sun", "10:00"],
    ]);
  });

  test("[RTN-3][MOM-9] a session with no room this week isn't placed, and the reply says so once, in one sentence however many routines", () => {
    // Tom is away from Monday to Friday evening: only the weekend is free.
    const away = facts({ events: [event("Conference", at(MON, 0), at("2026-11-06", 23, 59), ["tom"])] });
    const gaps = allowedSessionGaps(away, routine(), QUIET, WEEK, at(MON, 5, 30), []);
    const { chosen, missing } = chooseSessions(gaps, 3, TZ);
    expect(chosen.map(day)).toEqual(["sat", "sun"]);
    expect(missing).toBe(1);
    expect(placedWords([{ routine: routine(), week: MON, placed: chosen, missing }], "2026-11-06", TZ)).toBe("Placed in your free time: tomorrow at 10:00 and Sunday at 10:00. No room for it a third time this week, so it isn't on.");
    expect(placedWords([{ routine: routine(), week: MON, placed: [], missing: 3 }], MON, TZ)).toBe("No room for it this week, so it isn't on.");
    const guitar = routine({ id: "r2", title: "Guitar" });
    expect(placedWords([{ routine: routine(), week: MON, placed: chosen, missing }, { routine: guitar, week: MON, placed: chosen.slice(0, 1), missing: 2 }], "2026-11-06", TZ)).toBe(
      "Placed in your free time: Bike ride tomorrow at 10:00 and Sunday at 10:00; Guitar tomorrow at 10:00. No room this week for Bike ride a third time and Guitar a second and third time, so those aren't on.",
    );
  });

  test("[RTN-3] the next four weeks: the weeks they touch, rolling on each day, and how a week is said", () => {
    expect(weeksAhead(MON)).toEqual([MON, "2026-11-09", "2026-11-16", "2026-11-23"]);
    // On Tuesday the four weeks reach into the week of 30 November, so it is placed that morning.
    expect(weeksAhead("2026-11-03")).toEqual([MON, "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"]);
    expect(weeksAhead("2026-11-08")).toEqual([MON, "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"]);
    expect(weekWords(MON, "2026-11-04")).toBe("this week");
    expect(weekWords("2026-11-09", "2026-11-08")).toBe("next week");
    expect(weekWords("2026-11-30", MON)).toBe("the week of 30 November");
  });

  test("[RTN-3][MOM-9] the reply says this week's times, then that the next four weeks are on too, and names any later week short of room", () => {
    const bike = routine();
    const guitar = routine({ id: "r2", title: "Guitar" });
    const thisWeek = { routine: bike, week: MON, placed: [slot("2026-11-04", 18)], missing: 0 };
    const later = (week: LocalDate, r: Routine, missing = 0) => ({ routine: r, week, placed: [slot(week, 18)], missing });
    expect(placedWords([thisWeek, later("2026-11-09", bike), later("2026-11-16", bike)], MON, TZ)).toBe(
      "Placed in your free time: Wednesday at 18:00. They're also on your Week and calendar for the next four weeks, and keep going after that.",
    );
    // Saved on a Sunday evening with no time left this week: only the weeks ahead.
    expect(placedWords([{ routine: bike, week: MON, placed: [], missing: 3 }, later("2026-11-09", bike)], "2026-11-08", TZ)).toBe(
      "No room for it this week, so it isn't on. They're on your Week and calendar for the next four weeks, and keep going after that.",
    );
    // RTN-4: with no calendar of their own the house writes to, they're on Week only.
    expect(placedWords([thisWeek, later("2026-11-09", bike)], MON, TZ, false)).toBe("Placed in your free time: Wednesday at 18:00. They're also on your Week for the next four weeks, and keep going after that.");
    expect(placedWords([thisWeek, later("2026-11-09", bike, 1), later("2026-11-16", guitar), later("2026-11-30", bike, 2), later("2026-11-30", guitar, 1)], MON, TZ)).toBe(
      "Placed in your free time: Bike ride Wednesday at 18:00. They're also on your Week and calendar for the next four weeks, and keep going after that. Some later weeks are short of room, so not every session is on: Bike ride in next week and the week of 30 November and Guitar in the week of 30 November.",
    );
  });

  test("[RTN-3] a session placed ahead is on top of something added to its owner's calendar since, and only then", () => {
    const swim = { owner: "tom", startsAt: at(MON, 18).toISOString(), endsAt: at(MON, 19).toISOString() };
    expect(sessionClashes(swim, [event("Dentist", at(MON, 18, 30), at(MON, 19, 30), ["tom"])])).toBe(true);
    // Away counts too; someone else's event, or one just before, doesn't.
    expect(sessionClashes(swim, [{ ...event("Trip", at(MON, 0), at("2026-11-03", 0), []), away: ["tom"] }])).toBe(true);
    expect(sessionClashes(swim, [event("Call", at(MON, 18), at(MON, 19), ["priya"]), event("Run", at(MON, 17), at(MON, 18), ["tom"])])).toBe(false);
    expect(sessionClashes({ ...swim, startsAt: null, endsAt: null }, [event("Dentist", at(MON, 18), at(MON, 19), ["tom"])])).toBe(false);
  });

  test("[RTN-3] a session sits among the day's timed things in time order", () => {
    const blocks = [ev("nursery", Section.now, null), ev("call", Section.later, "13:00"), ev("dinner", Section.later, "19:30"), ev("plumber", Section.fits, null)];
    expect(ids(withSessions(blocks, [ev("bike", Section.later, "18:00")], append))).toEqual(["nursery", "call", "bike", "dinner", "plumber"]);
    expect(ids(withSessions(blocks, [ev("late", Section.later, "21:00")], append))).toEqual(["nursery", "call", "dinner", "late", "plumber"]);
    expect(ids(withSessions([ev("nursery", Section.now, null)], [ev("bike", Section.later, "18:00")], append))).toEqual(["nursery", "bike"]);
  });
});
