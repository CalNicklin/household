import { Meridiem, PartOfDay, ReminderDay, Weekday, type When } from "@household/contracts";
import { describe, expect, test } from "vitest";
import { atLocal } from "../time.ts";
import { cronTimes, cronTimesBetween, dayOf, resolveWhen, retime, WhenProblem } from "./when.ts";

const TZ = "Europe/London";
const MON = "2026-11-02";
const TUE = "2026-11-03";
const at = (h: number, m = 0, date = MON) => atLocal(date, h, m, TZ);
/** The day and time a when resolves to, or its problem. */
const day = (w: When, now: Date, onDate?: string) => {
  const r = resolveWhen(w, now, TZ, onDate);
  return r.ok ? { date: r.when.date, time: r.when.time } : r.problem;
};

describe("GT-3 / CAP-10: when, from the fields the model read", () => {
  test("[GT-3][CAP-10] nothing said, or just today, is later today with no time", () => {
    for (const w of [{}, { on: ReminderDay.today }]) expect(day(w, at(14)), JSON.stringify(w)).toEqual({ date: MON, time: null });
  });

  test("[GT-3][CAP-10] 'tonight' is 8pm today; said after 8pm it is later today with no time", () => {
    expect(day({ part: PartOfDay.tonight }, at(14))).toEqual({ date: MON, time: "20:00" });
    expect(day({ part: PartOfDay.tonight }, at(21, 10))).toEqual({ date: MON, time: null });
    expect(day({ part: PartOfDay.evening }, at(9))).toEqual({ date: MON, time: "19:00" });
  });

  test("[GT-3][CAP-10] 'at 8' is the next 8 o'clock still to come today; 'at 3' is the afternoon; am and pm are as said", () => {
    expect(day({ at: { hour: 8 } }, at(14))).toEqual({ date: MON, time: "20:00" });
    expect(day({ at: { hour: 8 } }, at(6))).toEqual({ date: MON, time: "08:00" });
    expect(day({ at: { hour: 3 } }, at(9))).toEqual({ date: MON, time: "15:00" });
    expect(day({ at: { hour: 8, minute: 30, meridiem: Meridiem.pm } }, at(9))).toEqual({ date: MON, time: "20:30" });
    expect(day({ at: { hour: 7, meridiem: Meridiem.am } }, at(5))).toEqual({ date: MON, time: "07:00" });
    expect(day({ at: { hour: 8 }, part: PartOfDay.tonight }, at(6))).toEqual({ date: MON, time: "20:00" });
    expect(day({ at: { hour: 17, minute: 45 } }, at(9))).toEqual({ date: MON, time: "17:45" });
  });

  test("[GT-3][CAP-10] a clock time that can't be is never guessed at", () => {
    expect(day({ at: { hour: 13, meridiem: Meridiem.pm } }, at(9))).toBe(WhenProblem.badClock);
    expect(day({ at: { hour: 0, meridiem: Meridiem.am } }, at(9))).toBe(WhenProblem.badClock);
  });

  test("[GT-3][CAP-10] tomorrow, a weekday or a date is that day (PRO-2): a weekday is the next one, today included", () => {
    expect(day({ on: ReminderDay.tomorrow }, at(14))).toEqual({ date: TUE, time: null });
    expect(day({ on: ReminderDay.tomorrow, part: PartOfDay.morning }, at(14))).toEqual({ date: TUE, time: "09:00" });
    expect(day({ on: ReminderDay.tomorrow, at: { hour: 8 } }, at(14))).toEqual({ date: TUE, time: "08:00" });
    expect(day({ on: Weekday.fri }, at(14))).toEqual({ date: "2026-11-06", time: null });
    expect(day({ on: Weekday.mon }, at(14))).toEqual({ date: MON, time: null });
    expect(day({ on: "2026-11-04" }, at(14))).toEqual({ date: "2026-11-04", time: null });
    expect(dayOf(Weekday.sun, MON)).toBe("2026-11-08");
  });

  test("[GT-3][CAP-10] today's weekday with a time already gone is next week's; with a time still to come, or none, it is today", () => {
    expect(day({ on: Weekday.mon, at: { hour: 9 } }, at(14))).toEqual({ date: MON, time: "21:00" });
    expect(day({ on: Weekday.mon, at: { hour: 9 } }, at(10))).toEqual({ date: MON, time: "21:00" });
    expect(day({ on: Weekday.mon, at: { hour: 9, meridiem: Meridiem.am } }, at(14))).toEqual({ date: "2026-11-09", time: "09:00" });
    expect(day({ on: Weekday.mon, part: PartOfDay.morning }, at(14))).toEqual({ date: "2026-11-09", time: "09:00" });
    expect(day({ on: Weekday.mon, at: { hour: 18 } }, at(14))).toEqual({ date: MON, time: "18:00" });
    expect(day({ on: Weekday.mon, part: PartOfDay.evening }, at(14))).toEqual({ date: MON, time: "19:00" });
    expect(day({ on: Weekday.mon }, at(14))).toEqual({ date: MON, time: null });
  });

  test("[GT-3][CAP-10] 'today' with a time already gone, or a day already gone, is a problem for the handler to word, never next week", () => {
    const r = resolveWhen({ on: ReminderDay.today, at: { hour: 9, meridiem: Meridiem.am } }, at(14), TZ);
    expect(r).toMatchObject({ ok: false, problem: WhenProblem.gone, time: "09:00", date: MON });
    expect(day({ at: { hour: 13, minute: 0 } }, at(14))).toBe(WhenProblem.gone);
    expect(day({ on: "2026-11-01" }, at(14))).toBe(WhenProblem.gone);
  });

  test("[GT-3][CAP-10] 'in an hour' and 'in 20 minutes' count from now", () => {
    expect(day({ inMinutes: 60 }, at(14, 5))).toEqual({ date: MON, time: "15:05" });
    expect(day({ inMinutes: 20 }, at(23, 50))).toEqual({ date: TUE, time: "00:10" });
  });

  test("[GT-3] it says what it assumed: the hour it chose, and the time a part of the day means", () => {
    const eight = resolveWhen({ at: { hour: 8 } }, at(14), TZ);
    expect(eight.ok && eight.when.assumed).toEqual(["20:00 for 8"]);
    const morning = resolveWhen({ on: ReminderDay.tomorrow, part: PartOfDay.morning }, at(14), TZ);
    expect(morning.ok && morning.when.assumed).toEqual(["09:00 for the morning"]);
    const said = resolveWhen({ at: { hour: 8, meridiem: Meridiem.pm } }, at(14), TZ);
    expect(said.ok && said.when.assumed).toEqual([]);
  });
});

const span = (w: When) => {
  const r = resolveWhen(w, at(14), TZ);
  return r.ok ? [r.when.date, r.when.last] : r.problem;
};

describe("GT-3 / HOU-156: days that run on, windows and days of the week", () => {
  test("[GT-3][MOM-4] until is the last day: a weekday from the first day on, tomorrow, or a date; before the first is a problem", () => {
    expect(span({ on: Weekday.sat, until: Weekday.sun })).toEqual(["2026-11-07", "2026-11-08"]);
    expect(span({ on: Weekday.sat, until: Weekday.mon })).toEqual(["2026-11-07", "2026-11-09"]);
    expect(span({ until: ReminderDay.tomorrow })).toEqual([MON, TUE]);
    expect(span({ on: Weekday.fri })).toEqual(["2026-11-06", "2026-11-06"]);
    expect(span({ on: "2026-11-07", until: "2026-11-05" })).toBe(WhenProblem.backwards);
  });

  test("[GT-3] a window and the days of the week are kept as said", () => {
    const r = resolveWhen({ on: Weekday.thu, window: { from: "08:00", to: "13:00" } }, at(14), TZ);
    expect(r.ok && r.when).toMatchObject({ date: "2026-11-05", window: { from: "08:00", to: "13:00" } });
    const d = resolveWhen({ days: [Weekday.sat, Weekday.sun] }, at(14), TZ);
    expect(d.ok && d.when.days).toEqual([Weekday.sat, Weekday.sun]);
  });
});

describe("GT-3 / GT-14: repeating at a fixed time", () => {
  test("[GT-3][GT-14] a cron's first time is its next one in the house's time zone", () => {
    const r = resolveWhen({ cron: "0 7 * * 1" }, at(14), TZ);
    expect(r.ok && r.when).toMatchObject({ date: "2026-11-09", time: "07:00", cron: "0 7 * * 1" });
    const early = resolveWhen({ cron: "0 7 * * 1" }, at(6), TZ);
    expect(early.ok && early.when).toMatchObject({ date: MON, time: "07:00" });
  });

  test("[GT-3][GT-14] a cron with a day or time beside it, or one that never comes round, is a problem", () => {
    expect(day({ cron: "0 7 * * 1", on: Weekday.mon }, at(14))).toBe(WhenProblem.mixed);
    expect(day({ cron: "0 7 30 2 *" }, at(14))).toBe(WhenProblem.never);
  });

  test("[GT-3][GT-14] on a clock-change day, a time that doesn't exist moves to the next that does, and one that happens twice counts once", () => {
    // 29 March 2026: 01:00 GMT becomes 02:00 BST, so 01:30 never happens that night.
    const spring = cronTimes("30 1 * * *", atLocal("2026-03-28", 0, 0, TZ), TZ, 3).map((d) => d.toISOString());
    expect(spring).toEqual(["2026-03-28T01:30:00.000Z", "2026-03-29T01:30:00.000Z", "2026-03-30T00:30:00.000Z"]);
    // 25 October 2026: 02:00 BST becomes 01:00 GMT, so 01:30 happens twice; it reminds once.
    const autumn = cronTimesBetween("30 1 * * *", new Date("2026-10-24T22:00:00Z"), new Date("2026-10-25T23:00:00Z"), TZ);
    expect(autumn).toHaveLength(1);
  });

  test("[GT-14] the times between two moments are every occurrence in them", () => {
    const mondays = cronTimesBetween("0 7 * * 1", at(0), at(23, 59, "2026-11-23"), TZ).map((d) => d.toISOString());
    expect(mondays).toEqual(["2026-11-02T07:00:00.000Z", "2026-11-09T07:00:00.000Z", "2026-11-16T07:00:00.000Z", "2026-11-23T07:00:00.000Z"]);
  });
});

describe("GT-3 / HOU-174: a thing's new time", () => {
  const WED = "2026-11-04";
  const boy = { date: WED, time: "09:00" };
  const moved = (w: When, current = boy) => {
    const r = retime(w, current, at(14), TZ);
    return r === null ? null : r.ok ? { date: r.when.date, time: r.when.time } : r.problem;
  };
  test("[GT-3][CAP-10] a time alone keeps its day; a day alone keeps its time", () => {
    expect(moved({ at: { hour: 7, minute: 30 } })).toEqual({ date: WED, time: "07:30" });
    expect(moved({ at: { hour: 8, meridiem: Meridiem.am } })).toEqual({ date: WED, time: "08:00" });
    expect(moved({ on: Weekday.thu })).toEqual({ date: "2026-11-05", time: "09:00" });
    expect(moved({ on: Weekday.mon })).toEqual({ date: "2026-11-09", time: "09:00" });
    expect(moved({ on: Weekday.mon }, { date: WED, time: "18:00" })).toEqual({ date: MON, time: "18:00" });
    expect(moved({ on: ReminderDay.tomorrow, at: { hour: 8 } })).toEqual({ date: TUE, time: "08:00" });
  });

  test("[GT-3][CAP-10] nothing about when is asked about, never guessed; noTime takes the time off", () => {
    expect(moved({})).toBeNull();
    expect(moved({ on: ReminderDay.today, noTime: true })).toEqual({ date: MON, time: null });
    expect(moved({ noTime: true })).toEqual({ date: WED, time: null });
  });
});
