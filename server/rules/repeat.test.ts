import { describe, expect, test } from "vitest";
import { atLocal } from "../time.ts";
import { caughtUp, cronWords, isAt, nextOccurrence, occurrenceIn, repeatWords, tapValue } from "./repeat.ts";

const TZ = "Europe/London";
const MON = "2026-11-02";
const TUE = "2026-11-03";
const NEXT_MON = "2026-11-09";
const BINS = "0 7 * * 1";
const at = (date: string, h: number, m = 0) => atLocal(date, h, m, TZ);
const bins = (date: string, time: string | null = "07:00") => ({ date, time, cron: BINS });

describe("GT-14: a repeating reminder moves on from one occurrence to the next", () => {
  test("[GT-14][CAP-10] the occurrence after one is the cron's next time, in the house's time zone", () => {
    expect(nextOccurrence(BINS, { date: MON, time: "07:00" }, TZ)).toEqual({ date: NEXT_MON, time: "07:00" });
    // Moved by Later to Tuesday: the next is still Monday's.
    expect(nextOccurrence(BINS, { date: TUE, time: "07:00" }, TZ)).toEqual({ date: NEXT_MON, time: "07:00" });
    // Changed to no time on its day: the next is after that day.
    expect(nextOccurrence("0 7,19 * * *", { date: MON, time: null }, TZ)).toEqual({ date: TUE, time: "07:00" });
    expect(nextOccurrence("0 7,19 * * *", { date: MON, time: "07:00" }, TZ)).toEqual({ date: MON, time: "19:00" });
    // Across the clock going back (25 October 2026), still 07:00 in the house's time.
    expect(nextOccurrence("0 7 * * 0", { date: "2026-10-18", time: "07:00" }, TZ)).toEqual({ date: "2026-10-25", time: "07:00" });
    expect(nextOccurrence("0 7 30 2 *", { date: MON, time: "07:00" }, TZ)).toBeNull();
  });

  test("[GT-14][CAP-10] an occurrence stays all its day, under Now once due, until a later one of its times comes", () => {
    expect(caughtUp(bins(MON), at(MON, 6, 45), TZ)).toBeNull();
    expect(caughtUp(bins(MON), at(MON, 7, 0), TZ)).toBeNull();
    expect(caughtUp(bins(MON), at(MON, 23, 59), TZ)).toBeNull();
    // A one-off never moves.
    expect(caughtUp({ date: MON, time: "07:00", cron: null }, at(TUE, 9), TZ)).toBeNull();
    // Already at a later occurrence (Done moved it on): nothing to do.
    expect(caughtUp(bins(NEXT_MON), at(TUE, 9), TZ)).toBeNull();
  });

  test("[GT-14][CAP-10] once its day has ended it moves to the next still to come", () => {
    expect(caughtUp(bins(MON), at(TUE, 0, 15), TZ)).toEqual({ date: NEXT_MON, time: "07:00" });
    // Moved by Later to Tuesday and left open: next Monday's.
    expect(caughtUp(bins(TUE), at("2026-11-04", 0, 15), TZ)).toEqual({ date: NEXT_MON, time: "07:00" });
  });

  test("[GT-14][CAP-10] once a later time has come, it moves to the latest already come, which is due; missed ones are not caught up one by one", () => {
    const twice = { date: MON, time: "07:00", cron: "0 7,19 * * *" };
    expect(caughtUp(twice, at(MON, 18, 59), TZ)).toBeNull();
    expect(caughtUp(twice, at(MON, 19, 0), TZ)).toEqual({ date: MON, time: "19:00" });
    // Three days with nothing running: today's 07:00 (due), not Tuesday's or Wednesday's.
    expect(caughtUp(twice, at("2026-11-05", 8), TZ)).toEqual({ date: "2026-11-05", time: "07:00" });
    // A day left with no time and nothing yet today: today's first.
    expect(caughtUp({ ...twice, time: null }, at(TUE, 6), TZ)).toEqual({ date: TUE, time: "07:00" });
  });

  test("[GT-14] a repeating reminder's buttons name their occurrence, and a tap is read back only from that shape", () => {
    expect(tapValue(bins(MON))).toEqual({ value: "2026-11-02T07:00" });
    expect(tapValue({ date: MON, time: "07:00", cron: null })).toEqual({});
    expect(occurrenceIn("2026-11-02T07:00")).toEqual({ date: MON, time: "07:00" });
    for (const v of [null, "", "2026-11-03", "07:00", "2026-11-02T7:00", "2026-11-02T07:00T08:00", "tomorrow"]) expect(occurrenceIn(v)).toBeNull();
    expect(isAt({ date: MON, time: "07:00" }, { date: MON, time: "07:00" })).toBe(true);
    expect(isAt({ date: NEXT_MON, time: "07:00" }, { date: MON, time: "07:00" })).toBe(false);
    expect(repeatWords(bins(MON))).toBe(", repeating");
    expect(repeatWords({ cron: null })).toBe("");
  });
});

describe("GT-14: a repeating reminder said back in words", () => {
  test("[GT-14][CAP-10] how often it comes, in the house's words", () => {
    expect(cronWords(BINS)).toBe("every Monday at 07:00");
    expect(cronWords("30 19 * * 1-5")).toBe("every weekday at 19:30");
    expect(cronWords("0 7 * * *")).toBe("every day at 07:00");
    expect(cronWords("0 7 * * 1,4")).toBe("every Monday and Thursday at 07:00");
    expect(cronWords("0 9 * * 0")).toBe("every Sunday at 09:00");
    expect(cronWords("0 9 * * 7")).toBe("every Sunday at 09:00");
    expect(cronWords("0 9 * * 6,0")).toBe("every weekend day at 09:00");
    expect(cronWords("0 7 1 * *")).toBe("on its own schedule");
  });
});
