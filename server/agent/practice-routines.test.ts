import { RoutineCondition, stepRoutineMinutes as stepMinutes, Weekday } from "@household/contracts";
import { describe, expect, test } from "vitest";
import { routinesWords, routineTitles, routineWords, sessionMinutes } from "../rules/routine.ts";
import { readChange, readRoutine, whichRoutine } from "./practice-routines.ts";

const often = (s: string) => readRoutine(s)?.timesPerWeek;
const long = (s: string) => readRoutine(s)?.minutes;

describe("RTN-1 (practice model): a routine read from what someone said or wrote", () => {
  test("[RTN-1] Cal's own words: guitar practice, three times a week, about 30 minutes", () => {
    expect(readRoutine("guitar practice, three times a week, about 30 minutes")).toEqual({ title: "Guitar practice", timesPerWeek: 3, minutes: 30, conditions: [], days: [] });
  });

  test("[RTN-1] how often: numbers, words, 'x', daily, every other day, named days", () => {
    expect(often("stretching 3x a week")).toBe(3);
    expect(often("swim twice per week")).toBe(2);
    expect(often("yoga once a week")).toBe(1);
    expect(often("4 times weekly core workout")).toBe(4);
    expect(often("guitar every day for 20 minutes")).toBe(7);
    expect(often("piano daily")).toBe(7);
    expect(often("run every other day")).toBe(3);
    expect(often("gym every Monday and Thursday")).toBe(2);
    expect(often("climbing on Tuesdays, Thursdays and Saturdays")).toBe(3);
    expect(often("long walk weekly")).toBe(1);
  });

  test("[RTN-1] how long: minutes, hours, half an hour, an hour and a half, ranges take the longer end", () => {
    expect(long("run 45 mins twice a week")).toBe(45);
    expect(long("bike ride 2 hours on weekends")).toBe(120);
    expect(long("guitar for an hour")).toBe(60);
    expect(long("meditate half an hour daily")).toBe(30);
    expect(long("long run, an hour and a half")).toBe(90);
    expect(long("1.5 hrs swim")).toBe(90);
    expect(long("practice scales 20-30 minutes")).toBe(30);
  });

  test("[RTN-1] hours and minutes together are both read: 1 hour 30 minutes is 90", () => {
    expect(readRoutine("yoga 1 hour 15 min")).toMatchObject({ title: "Yoga", minutes: 75 });
    expect(readRoutine("1 hour 30 minutes yoga")).toMatchObject({ title: "Yoga", minutes: 90 });
    expect(long("long ride 2 hrs and 30 mins")).toBe(150);
  });

  test("[RTN-1] a condition ruled out is never asked for: not at weekends is weekdays, no evenings is any time", () => {
    expect(readRoutine("guitar 3 times a week, no weekends")).toEqual({ title: "Guitar", timesPerWeek: 3, minutes: 30, conditions: [RoutineCondition.weekdays], days: [] });
    expect(readRoutine("swim twice a week, not in the evenings")).toEqual({ title: "Swim", timesPerWeek: 2, minutes: 30, conditions: [], days: [] });
    expect(readRoutine("Run 3x a week, not weekends")?.conditions).toEqual([RoutineCondition.weekdays]);
  });

  test("[RTN-1] a name keeps its hyphens and drops 'go for'; a long one is cut at a whole word", () => {
    expect(readRoutine("Tai-chi twice a week")?.title).toBe("Tai-chi");
    expect(readRoutine("pull-ups every day 15 minutes")?.title).toBe("Pull-ups");
    expect(readRoutine("Guitar - 3x a week, 30 min")?.title).toBe("Guitar");
    expect(readRoutine("go for a run 3 times a week")?.title).toBe("Run");
    const cut = readRoutine(`${"practise the very long and winding scales ".repeat(4)}twice a week`)?.title ?? "";
    expect(cut.length).toBeLessThanOrEqual(60);
    expect(cut).toMatch(/[a-z]$/);
  });

  test("[RTN-1] a length is kept as said, within a sensible session; one tap steps it by 15 minutes", () => {
    expect(sessionMinutes(20)).toBe(20);
    expect(sessionMinutes(5)).toBe(15);
    expect(sessionMinutes(600)).toBe(240);
    expect(stepMinutes(20, 1)).toBe(30);
    expect(stepMinutes(20, -1)).toBe(15);
    expect(stepMinutes(30, 1)).toBe(45);
    expect(stepMinutes(30, -1)).toBe(15);
    expect(stepMinutes(15, -1)).toBe(15);
    expect(stepMinutes(240, 1)).toBe(240);
  });

  test("[RTN-1] conditions: daylight, dry weather, mornings, evenings, weekdays, weekends", () => {
    expect(readRoutine("bike ride twice a week when it's dry, in daylight, 2 hours")).toEqual({
      title: "Bike ride",
      timesPerWeek: 2,
      minutes: 120,
      conditions: [RoutineCondition.daylight, RoutineCondition.dry],
      days: [],
    });
    expect(readRoutine("strength training 3 times a week in the evenings")?.conditions).toEqual([RoutineCondition.evenings]);
    expect(readRoutine("run before work, 30 min")?.conditions).toEqual([RoutineCondition.mornings]);
    expect(readRoutine("long ride at weekends")?.conditions).toEqual([RoutineCondition.weekends]);
    expect(readRoutine("guitar every weekday, 15 minutes")).toEqual({ title: "Guitar", timesPerWeek: 5, minutes: 15, conditions: [RoutineCondition.weekdays], days: [] });
  });

  test("[RTN-1] what the words don't say is once a week, half an hour, any time: shown to fix, never guessed", () => {
    expect(readRoutine("Get out on my bike")).toEqual({ title: "Bike", timesPerWeek: 1, minutes: 30, conditions: [], days: [] });
    expect(readRoutine("play guitar")).toEqual({ title: "Play guitar", timesPerWeek: 1, minutes: 30, conditions: [], days: [] });
  });

  test("[RTN-1] a line from a written plan keeps its name; a phrase with no name is not a routine", () => {
    expect(readRoutine("Intervals - 40 min - Wednesday")).toEqual({ title: "Intervals", timesPerWeek: 1, minutes: 40, conditions: [], days: [Weekday.wed] });
    expect(readRoutine("Run 5k 3x a week")?.title).toBe("Run 5k");
    expect(readRoutine("three times a week, 30 minutes")).toBeNull();
    expect(readRoutine("   ")).toBeNull();
  });

  test("[RTN-1] the parts read back in words for the confirmation", () => {
    expect(routineWords({ timesPerWeek: 3, minutes: 30 })).toBe("3 times a week, 30 min");
    expect(routineWords({ timesPerWeek: 1, minutes: 60 })).toBe("once a week, 1 hour");
    expect(routineWords({ timesPerWeek: 2, minutes: 90 })).toBe("twice a week, 1 h 30 min");
    expect(routineWords({ timesPerWeek: 7, minutes: 120 })).toBe("every day, 2 hours");
  });
});

describe("RTN-1 (practice model): a change said in the chat, to a routine waiting to be saved", () => {
  const none = { timesPerWeek: 1, conditions: [], days: [] };
  test("[RTN-1] how often and how long", () => {
    expect(readChange("make it four times a week", none)).toEqual({ timesPerWeek: 4 });
    expect(readChange("twice a week is enough", none)).toEqual({ timesPerWeek: 2 });
    expect(readChange("45 minutes", none)).toEqual({ minutes: 45 });
    expect(readChange("make guitar 3x a week for an hour", none)).toEqual({ timesPerWeek: 3, minutes: 60 });
  });

  test("[RTN-1] conditions: added, only, taken off, or any time", () => {
    expect(readChange("evenings please", { ...none, conditions: [RoutineCondition.dry] })).toEqual({ conditions: [RoutineCondition.dry, RoutineCondition.evenings] });
    expect(readChange("evenings only", { ...none, conditions: [RoutineCondition.dry] })).toEqual({ conditions: [RoutineCondition.evenings] });
    expect(readChange("not at weekends", { ...none, conditions: [RoutineCondition.weekends, RoutineCondition.daylight] })).toEqual({ conditions: [RoutineCondition.daylight] });
    expect(readChange("doesn't need to be dry", { ...none, conditions: [RoutineCondition.dry] })).toEqual({ conditions: [] });
    expect(readChange("any time is fine", { ...none, conditions: [RoutineCondition.evenings] })).toEqual({ conditions: [] });
  });

  test("[RTN-1] a new name", () => {
    expect(readChange("call it guitar scales", none)).toEqual({ title: "Guitar scales" });
    expect(readChange('rename it to "Long ride"', none)).toEqual({ title: "Long ride" });
  });

  test("[RTN-1] words that change nothing the rules can read are not guessed at", () => {
    expect(readChange("hmm, not sure", none)).toBeNull();
  });

  test("[RTN-1] which one: the only one, or the one named; otherwise ask", () => {
    const guitar = { title: "Guitar practice" };
    const bike = { title: "Bike ride" };
    expect(whichRoutine("make it twice a week", [guitar])).toBe(guitar);
    expect(whichRoutine("make the bike ride at weekends", [guitar, bike])).toBe(bike);
    expect(whichRoutine("guitar 4 times a week", [guitar, bike])).toBe(guitar);
    expect(whichRoutine("make it twice a week", [guitar, bike])).toBeNull();
  });

  test("[RTN-1] read back in words, conditions and all", () => {
    expect(routineWords({ timesPerWeek: 1, minutes: 120, conditions: [RoutineCondition.daylight, RoutineCondition.weekends] })).toBe("once a week, 2 hours, in daylight and weekends");
    expect(routinesWords([{ title: "Guitar", timesPerWeek: 3, minutes: 30, conditions: [], days: [] }, { title: "Stretching", timesPerWeek: 7, minutes: 15, conditions: [], days: [] }])).toBe("Guitar, 3 times a week, 30 min; Stretching, every day, 15 min");
    expect(routineTitles([{ title: "Guitar" }, { title: "Bike ride" }, { title: "Stretching" }])).toBe("Guitar, Bike ride and Stretching");
  });
});

/**
 * RTN-1: Cal's own messages from the real house, word for word (dictated, so with "tue", a curly
 * apostrophe and no full stops where you'd expect them), about a photo of a training plan.
 */
describe("RTN-1 (practice model): real messages, as typed or dictated", () => {
  const { mon, tue, wed, thu, fri, sat, sun } = Weekday;
  const mtb = { timesPerWeek: 2, conditions: [], days: [] };

  test("[RTN-1] 'Workout takes about 40 mins': 40 minutes, nothing else", () => {
    expect(readChange("Workout takes about 40 mins", { ...mtb, timesPerWeek: 3 })).toEqual({ minutes: 40 });
  });

  test("[RTN-1] 'Mum should be about 1.5hrs 2 x per week': an hour and a half, twice a week (never 4 hours)", () => {
    expect(readChange("Mum should be about 1.5hrs 2 x per week", { ...mtb, timesPerWeek: 1 })).toEqual({ timesPerWeek: 2, minutes: 90 });
    expect(readChange("MTB about 1.5 hrs, 2x a week", { ...mtb, timesPerWeek: 1 })).toEqual({ timesPerWeek: 2, minutes: 90 });
    expect(readRoutine("MTB 1.5hrs 2 x per week")).toEqual({ title: "MTB", timesPerWeek: 2, minutes: 90, conditions: [], days: [] });
    expect(readChange("2hrs 30 twice a week", mtb)).toEqual({ timesPerWeek: 2, minutes: 150 });
  });

  test("[RTN-1] 'Working in is everyday': every day", () => {
    expect(readChange("Working in is everyday", { ...mtb, timesPerWeek: 1 })).toEqual({ timesPerWeek: 7 });
  });

  test("[RTN-1] 'I can’t do MTB on tue or Thursdays': not on those days, and still twice a week", () => {
    const rest = [mon, wed, fri, sat, sun];
    expect(readChange("I can’t do MTB on tue or Thursdays", mtb)).toEqual({ days: rest });
    expect(readChange("I can't do MTB on tue or Thursdays", mtb)).toEqual({ days: rest });
    expect(readChange("not on Tuesdays or Thursdays", mtb)).toEqual({ days: rest });
    expect(readChange("no MTB Tue/Thu", mtb)).toEqual({ days: rest });
    expect(readChange("I'm busy tues and thurs", mtb)).toEqual({ days: rest });
    expect(readChange("can't ride Thursday's or Tuesday's", mtb)).toEqual({ days: rest });
    // A day already ruled out stays out; ruling out another leaves the rest.
    expect(readChange("not Saturdays either", { ...mtb, days: rest })).toEqual({ days: [mon, wed, fri, sun] });
    // At weekends only, "can't do Sundays" leaves Saturday, and once a week.
    expect(readChange("can't do Sundays", { ...mtb, conditions: [RoutineCondition.weekends] })).toEqual({ timesPerWeek: 1, conditions: [], days: [sat] });
  });

  test("[RTN-1] days asked for: each one a session, or a choice when said with 'or'", () => {
    expect(readChange("make it Tuesdays and Thursdays", { ...mtb, timesPerWeek: 1 })).toEqual({ timesPerWeek: 2, days: [tue, thu] });
    expect(readChange("on Mon, Wed and Fri", mtb)).toEqual({ timesPerWeek: 3, days: [mon, wed, fri] });
    expect(readChange("Saturday or Sunday", { ...mtb, timesPerWeek: 1 })).toEqual({ conditions: [RoutineCondition.weekends] });
    expect(readChange("Monday to Friday", mtb)).toEqual({ conditions: [RoutineCondition.weekdays] });
    expect(readChange("Tue to Thu", mtb)).toEqual({ days: [tue, wed, thu] });
    expect(readChange("any day is fine", { ...mtb, days: [mon, wed] })).toEqual({ days: [] });
  });

  test("[RTN-1] days in a new routine, and words that only look like days", () => {
    expect(readRoutine("MTB 2x a week, not Tue or Thu")).toEqual({ title: "MTB", timesPerWeek: 2, minutes: 30, conditions: [], days: [mon, wed, fri, sat, sun] });
    expect(readRoutine("bike rides on Tuesdays and Thursdays")).toEqual({ title: "Bike rides", timesPerWeek: 2, minutes: 30, conditions: [], days: [tue, thu] });
    expect(readRoutine("long ride Saturday or Sunday, 3 hours")).toEqual({ title: "Long ride", timesPerWeek: 1, minutes: 180, conditions: [RoutineCondition.weekends], days: [] });
    expect(readRoutine("Run every Mon, Wed, Fri 40 mins")).toEqual({ title: "Run", timesPerWeek: 3, minutes: 40, conditions: [], days: [mon, wed, fri] });
    expect(readRoutine("walk in the sun")).toEqual({ title: "Walk in the sun", timesPerWeek: 1, minutes: 30, conditions: [], days: [] });
    expect(readRoutine("Fingerboard")).toEqual({ title: "Fingerboard", timesPerWeek: 1, minutes: 30, conditions: [], days: [] });
    // Three a week on two days can't be: one a day at most.
    expect(readRoutine("gym 3 times a week on Mondays and Fridays")?.timesPerWeek).toBe(2);
  });

  test("[RTN-1] read back with its days, so the house can say what it understood", () => {
    expect(routineWords({ timesPerWeek: 2, minutes: 90, conditions: [], days: [mon, wed, fri, sat, sun] })).toBe("twice a week, 1 h 30 min, not Tuesdays or Thursdays");
    expect(routineWords({ timesPerWeek: 2, minutes: 30, conditions: [], days: [tue, thu] })).toBe("twice a week, 30 min, Tuesdays and Thursdays");
    expect(routineWords({ timesPerWeek: 1, minutes: 30, conditions: [], days: [tue, thu] })).toBe("once a week, 30 min, Tuesdays or Thursdays");
  });
});
