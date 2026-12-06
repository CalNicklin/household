import { RoutineCondition, type RoutineParts, Weekday } from "@household/contracts";
import { describe, expect, test } from "vitest";
import { changeFromWords, routineFromWords, routineWords, waitingRoutinesWords } from "./routine.ts";

const { mon, tue, wed, thu, fri, sat, sun } = Weekday;
const routine = (over: Partial<RoutineParts> = {}): RoutineParts => ({ title: "MTB", timesPerWeek: 1, minutes: 30, conditions: [], days: [], ...over });

/**
 * RTN-1: the model reads what someone said into typed parts; these rules keep them. The cases are the
 * parts Cal's own messages should be read into (a photo of his training plan, then corrections he
 * dictated), so what is kept for them is pinned here.
 */
describe("RTN-1: a routine read from words, as the house keeps it", () => {
  test("[RTN-1] a part they didn't give is assumed (once a week, 30 minutes) and listed, so the house can say so", () => {
    expect(routineFromWords({ title: "Fingerboard" })).toEqual({ parts: routine({ title: "Fingerboard" }), assumed: ["timesPerWeek", "minutes"], notes: [] });
    expect(routineFromWords({ title: "Workout", timesPerWeek: 3 })).toEqual({ parts: routine({ title: "Workout", timesPerWeek: 3 }), assumed: ["minutes"], notes: [] });
  });

  test("[RTN-1] 'MTB 1.5hrs 2 x per week, not Tue or Thu': twice a week, 90 minutes, on the other five days", () => {
    const kept = routineFromWords({ title: "MTB", timesPerWeek: 2, minutes: 90, days: [sun, mon, wed, fri, sat] });
    expect(kept.parts).toEqual(routine({ timesPerWeek: 2, minutes: 90, days: [mon, wed, fri, sat, sun] }));
    expect(kept.assumed).toEqual([]);
  });

  test("[RTN-1] Monday to Friday is 'weekdays', Saturday and Sunday 'weekends', every day is any day", () => {
    expect(routineFromWords({ title: "Run", days: [mon, tue, wed, thu, fri] }).parts).toMatchObject({ conditions: [RoutineCondition.weekdays], days: [] });
    expect(routineFromWords({ title: "Long ride", days: [sat, sun], conditions: [RoutineCondition.daylight] }).parts).toMatchObject({ conditions: [RoutineCondition.daylight, RoutineCondition.weekends], days: [] });
    expect(routineFromWords({ title: "Stretching", timesPerWeek: 7, days: [mon, tue, wed, thu, fri, sat, sun] }).parts).toMatchObject({ conditions: [], days: [] });
  });

  test("[RTN-1] kept within what a session can be, and never more sessions than days, each said in a note", () => {
    const long = routineFromWords({ title: "Big ride", minutes: 300 });
    expect(long.parts.minutes).toBe(240);
    expect(long.notes).toEqual(["a session is kept between 15 minutes and 4 hours, so 300 minutes is 240"]);
    const tight = routineFromWords({ title: "Gym", timesPerWeek: 3, days: [mon, fri] });
    expect(tight.parts.timesPerWeek).toBe(2);
    expect(tight.notes).toEqual(["3 a week doesn't fit 2 days it may go on, at one a day, so it is 2 a week"]);
  });
});

describe("RTN-1: a change read from words, applied to a routine waiting to be saved", () => {
  test("[RTN-1] 'Workout takes about 40 mins. Mum should be about 1.5hrs 2 x per week. Working in is everyday.': each change only its parts", () => {
    expect(changeFromWords(routine({ title: "Workout", timesPerWeek: 3 }), { minutes: 40 }).parts).toEqual({ minutes: 40 });
    expect(changeFromWords(routine(), { timesPerWeek: 2, minutes: 90 }).parts).toEqual({ timesPerWeek: 2, minutes: 90 });
    expect(changeFromWords(routine({ title: "Working in" }), { timesPerWeek: 7 }).parts).toEqual({ timesPerWeek: 7 });
  });

  test("[RTN-1] 'I can’t do MTB on tue or Thursdays': its days change, and it stays twice a week", () => {
    const mtb = routine({ timesPerWeek: 2, minutes: 90 });
    expect(changeFromWords(mtb, { days: [mon, wed, fri, sat, sun] })).toEqual({ parts: { days: [mon, wed, fri, sat, sun] }, assumed: [], notes: [] });
  });

  test("[RTN-1] taking days down to fewer than its sessions brings the sessions down too, and says so", () => {
    const kept = changeFromWords(routine({ timesPerWeek: 2 }), { days: [sat] });
    expect(kept.parts).toEqual({ timesPerWeek: 1, days: [sat] });
    expect(kept.notes).toHaveLength(1);
  });

  test("[RTN-1] any day again, a new name, and a change to nothing changes nothing", () => {
    expect(changeFromWords(routine({ days: [mon, wed] }), { days: [] }).parts).toEqual({ days: [] });
    expect(changeFromWords(routine({ conditions: [RoutineCondition.weekends] }), { days: [sun] }).parts).toEqual({ conditions: [], days: [sun] });
    expect(changeFromWords(routine(), { title: " Mountain biking " }).parts).toEqual({ title: "Mountain biking" });
    expect(changeFromWords(routine(), { timesPerWeek: 1 }).parts).toEqual({});
  });
});

describe("RTN-1: what someone asks for that can't be kept as said", () => {
  test("[RTN-1] 'weekends only' on a routine kept off Tuesdays and Thursdays keeps it to the weekend, never dropped", () => {
    const mtb = routine({ timesPerWeek: 2, minutes: 90, days: [mon, wed, fri, sat, sun] });
    expect(changeFromWords(mtb, { conditions: [RoutineCondition.weekends] }).parts).toEqual({ conditions: [RoutineCondition.weekends], days: [] });
    expect(changeFromWords(mtb, { conditions: [RoutineCondition.weekdays] }).parts).toEqual({ days: [mon, wed, fri] });
    // None of its days are weekend days: it goes on the weekend.
    expect(changeFromWords(routine({ days: [tue, thu] }), { conditions: [RoutineCondition.weekends] }).parts).toEqual({ conditions: [RoutineCondition.weekends], days: [] });
  });

  test("[RTN-1] conditions that can never both hold mean either: neither is kept, and a note says so", () => {
    const kept = routineFromWords({ title: "Walk", conditions: [RoutineCondition.weekdays, RoutineCondition.weekends, RoutineCondition.dry] });
    expect(kept.parts.conditions).toEqual([RoutineCondition.dry]);
    expect(kept.notes).toHaveLength(1);
    const either = routineFromWords({ title: "Stretch", conditions: [RoutineCondition.mornings, RoutineCondition.evenings] });
    expect(either.parts.conditions).toEqual([]);
    expect(either.notes).toEqual(["mornings and evenings can't both hold, so it may go at any time of day: say mornings or evenings if one matters"]);
    // Weekdays and weekends asked for on a routine with days: every day, so the days it has stay.
    const mtb = routine({ timesPerWeek: 2, days: [mon, wed, fri, sat, sun] });
    expect(changeFromWords(mtb, { conditions: [RoutineCondition.weekdays, RoutineCondition.weekends] }).parts).toEqual({});
  });

  test("[RTN-1] a name keeps no list punctuation or leading number, so the numbered waiting list stays clear", () => {
    expect(routineFromWords({ title: "Run; 3. Yoga: every day" }).parts.title).toBe("Run Yoga every day");
    expect(routineFromWords({ title: "2.5k swim" }).parts.title).toBe("2.5k swim");
    expect(routineFromWords({ title: "1.5 mile run" }).parts.title).toBe("1.5 mile run");
    expect(routineFromWords({ title: "2) Fingerboard" }).parts.title).toBe("Fingerboard");
    expect(changeFromWords(routine(), { title: "MTB: long" }).parts).toEqual({ title: "MTB long" });
  });
});

describe("RTN-1: read back in words", () => {
  test("[RTN-1] with its days, and numbered while waiting, as change_routines names them", () => {
    expect(routineWords(routine({ timesPerWeek: 2, minutes: 90, days: [mon, wed, fri, sat, sun] }))).toBe("twice a week, 1 h 30 min, not Tuesdays or Thursdays");
    expect(routineWords(routine({ timesPerWeek: 2, days: [tue, thu] }))).toBe("twice a week, 30 min, Tuesdays and Thursdays");
    expect(routineWords(routine({ days: [tue, thu] }))).toBe("once a week, 30 min, Tuesdays or Thursdays");
    expect(waitingRoutinesWords([routine({ title: "Workout", timesPerWeek: 3, minutes: 40 }), routine()])).toBe("1. Workout: 3 times a week, 40 min; 2. MTB: once a week, 30 min");
  });
});
