import { describe, expect, test } from "vitest";
import { cronProblem, zWhen } from "@household/contracts";

describe("GT-2: one typed time for every tool", () => {
  test.each([
    ["0 7 * * 1", "every Monday at 7"],
    ["30 19 * * 1-5", "weekdays at 19:30"],
    ["0 8 1 * *", "the first of the month at 8"],
    ["15 9 * * mon,wed,fri", "named days"],
    ["0 20 * 12 *", "every day in December at 8pm"],
    ["0 9,17 * * *", "twice a day at fixed times"],
  ])("[GT-2] %s is a standard cron at a fixed time (%s)", (cron) => {
    expect(cronProblem(cron)).toBeNull();
    expect(zWhen.safeParse({ cron }).success).toBe(true);
  });

  test.each([
    ["* 7 * * 1", /minute can't be "\*": give a time, or leave cron out/],
    ["0 * * * *", /hour can't be "\*": give a time, or leave cron out/],
    ["*/15 9 * * *", /minute can't be "\*"/],
    ["0 0 7 * * 1", /exactly five fields/],
    ["0 7 * *", /exactly five fields/],
    ["@weekly", /macro: send five fields/],
    ["0 7 L * *", /L, W, # and \? aren't standard cron/],
    ["0 7 * * 1#2", /L, W, # and \? aren't standard cron/],
    ["0 7 15W * *", /L, W, # and \? aren't standard cron/],
    ["0 7 ? * 1", /L, W, # and \? aren't standard cron/],
    ["60 7 * * *", /minute 60 isn't in 0-59/],
    ["0 24 * * *", /hour 24 isn't in 0-23/],
    ["0 7 * * 8", /day of week 8 isn't in 0-7/],
    ["0 seven * * *", /hour "seven" isn't a number/],
  ])("[GT-2] %s is refused with what to send instead", (cron, said) => {
    expect(cronProblem(cron)).toMatch(said);
    const parsed = zWhen.safeParse({ cron });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toMatch(said);
  });

  test.each([
    [{}],
    [{ on: "tomorrow", part: "morning" }],
    [{ on: "wed", at: { hour: 7, minute: 30 } }],
    [{ on: "2026-11-07", until: "sun" }],
    [{ until: "tomorrow" }],
    [{ inMinutes: 60 }],
    [{ on: "thu", window: { from: "08:00", to: "13:00" } }],
    [{ days: ["sat", "sun"], part: "evening" }],
    [{ noTime: true }],
  ])("[GT-2] %j is a when", (when) => {
    expect(zWhen.safeParse(when).success).toBe(true);
  });

  test.each([
    [{ on: "next tuesday" }],
    [{ at: { hour: 25 } }],
    [{ at: { hour: 8, meridiem: "evening" } }],
    [{ window: { from: "8am", to: "1pm" } }],
    [{ until: "today" }],
    [{ inMinutes: 0 }],
    [{ days: ["weekend"] }],
    [{ noTime: false }],
  ])("[GT-2] %j is not a when: no phrase passes for a field", (when) => {
    expect(zWhen.safeParse(when).success).toBe(false);
  });
});
