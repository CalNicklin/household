import { RoutineCondition, stepRoutineMinutes as stepMinutes } from "@household/contracts";
import { describe, expect, test } from "vitest";
import { readChange, readRoutine, routinesWords, routineTitles, routineWords, sessionMinutes, whichRoutine } from "./routine.ts";

const often = (s: string) => readRoutine(s)?.timesPerWeek;
const long = (s: string) => readRoutine(s)?.minutes;

describe("RTN-1: a routine read from what someone said or wrote", () => {
  test("[RTN-1] Cal's own words: guitar practice, three times a week, about 30 minutes", () => {
    expect(readRoutine("guitar practice, three times a week, about 30 minutes")).toEqual({ title: "Guitar practice", timesPerWeek: 3, minutes: 30, conditions: [] });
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
    expect(readRoutine("guitar 3 times a week, no weekends")).toEqual({ title: "Guitar", timesPerWeek: 3, minutes: 30, conditions: [RoutineCondition.weekdays] });
    expect(readRoutine("swim twice a week, not in the evenings")).toEqual({ title: "Swim", timesPerWeek: 2, minutes: 30, conditions: [] });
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
    });
    expect(readRoutine("strength training 3 times a week in the evenings")?.conditions).toEqual([RoutineCondition.evenings]);
    expect(readRoutine("run before work, 30 min")?.conditions).toEqual([RoutineCondition.mornings]);
    expect(readRoutine("long ride at weekends")?.conditions).toEqual([RoutineCondition.weekends]);
    expect(readRoutine("guitar every weekday, 15 minutes")).toEqual({ title: "Guitar", timesPerWeek: 5, minutes: 15, conditions: [RoutineCondition.weekdays] });
  });

  test("[RTN-1] what the words don't say is once a week, half an hour, any time: shown to fix, never guessed", () => {
    expect(readRoutine("Get out on my bike")).toEqual({ title: "Bike", timesPerWeek: 1, minutes: 30, conditions: [] });
    expect(readRoutine("play guitar")).toEqual({ title: "Play guitar", timesPerWeek: 1, minutes: 30, conditions: [] });
  });

  test("[RTN-1] a line from a written plan keeps its name; a phrase with no name is not a routine", () => {
    expect(readRoutine("Intervals - 40 min - Wednesday")).toEqual({ title: "Intervals", timesPerWeek: 1, minutes: 40, conditions: [] });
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

describe("RTN-1: a change said in the chat, to a routine waiting to be saved", () => {
  const none = { conditions: [] };
  test("[RTN-1] how often and how long", () => {
    expect(readChange("make it four times a week", none)).toEqual({ timesPerWeek: 4 });
    expect(readChange("twice a week is enough", none)).toEqual({ timesPerWeek: 2 });
    expect(readChange("45 minutes", none)).toEqual({ minutes: 45 });
    expect(readChange("make guitar 3x a week for an hour", none)).toEqual({ timesPerWeek: 3, minutes: 60 });
  });

  test("[RTN-1] conditions: added, only, taken off, or any time", () => {
    expect(readChange("evenings please", { conditions: [RoutineCondition.dry] })).toEqual({ conditions: [RoutineCondition.dry, RoutineCondition.evenings] });
    expect(readChange("evenings only", { conditions: [RoutineCondition.dry] })).toEqual({ conditions: [RoutineCondition.evenings] });
    expect(readChange("not at weekends", { conditions: [RoutineCondition.weekends, RoutineCondition.daylight] })).toEqual({ conditions: [RoutineCondition.daylight] });
    expect(readChange("doesn't need to be dry", { conditions: [RoutineCondition.dry] })).toEqual({ conditions: [] });
    expect(readChange("any time is fine", { conditions: [RoutineCondition.evenings] })).toEqual({ conditions: [] });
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
    expect(routinesWords([{ title: "Guitar", timesPerWeek: 3, minutes: 30, conditions: [] }, { title: "Stretching", timesPerWeek: 7, minutes: 15, conditions: [] }])).toBe("Guitar, 3 times a week, 30 min; Stretching, every day, 15 min");
    expect(routineTitles([{ title: "Guitar" }, { title: "Bike ride" }, { title: "Stretching" }])).toBe("Guitar, Bike ride and Stretching");
  });
});
