import { describe, expect, test } from "vitest";
import { atLocal, startOfLocalDay } from "../time.ts";
import { deadlineOf, type NeededBy, neededByAt, tooLate } from "./deadline.ts";

const TZ = "Europe/London";
/** Monday 2 November at 9am, when the item is added. */
const NOW = atLocal("2026-11-02", 9, 0, TZ);
const at = (by: NeededBy) => {
  const r = neededByAt(by, NOW, TZ);
  return r.ok ? r.at.toISOString() : r.error;
};

describe("HOU-178: when an item is needed by, from the fields the model read", () => {
  test("[CAP-2] Cal's fridge, needed by Friday lunchtime, is needed by Friday 6 November at 12:00", () => {
    expect(at({ on: "fri", part: "midday" })).toBe(atLocal("2026-11-06", 12, 0, TZ).toISOString());
    expect(at({ on: "2026-11-06", at: { hour: 12 } })).toBe(atLocal("2026-11-06", 12, 0, TZ).toISOString());
  });

  test("[CAP-2] a day alone is all of that day: 'by Friday' is up to the start of Saturday", () => {
    expect(at({ on: "fri" })).toBe(startOfLocalDay("2026-11-07", TZ).toISOString());
    expect(at({ on: "2026-11-11" })).toBe(startOfLocalDay("2026-11-12", TZ).toISOString());
    expect(at({ on: "tomorrow" })).toBe(startOfLocalDay("2026-11-04", TZ).toISOString());
  });

  test("[CAP-2] a time on the day is read as everywhere else: morning, evening, an hour with no am or pm", () => {
    expect(at({ on: "thu", part: "morning" })).toBe(atLocal("2026-11-05", 9, 0, TZ).toISOString());
    expect(at({ on: "sat", part: "evening" })).toBe(atLocal("2026-11-07", 19, 0, TZ).toISOString());
    expect(at({ on: "wed", at: { hour: 4 } })).toBe(atLocal("2026-11-04", 16, 0, TZ).toISOString());
    expect(at({ on: "fri", at: { hour: 8, minute: 30, meridiem: "am" } })).toBe(atLocal("2026-11-06", 8, 30, TZ).toISOString());
  });

  test("[CAP-2] a day or time already gone is a problem worded for the person, never a guess", () => {
    expect(at({ on: "2026-11-01" })).toBe("Sunday 1 November has already gone.");
    expect(at({ on: "today", at: { hour: 8, meridiem: "am" } })).toBe("08:00 has already gone today.");
  });

  test("[CAP-2] the house says it from the stored instant: a time on a day, or the end of a day", () => {
    expect(deadlineOf({ neededBy: atLocal("2026-11-06", 12, 0, TZ).toISOString() }, TZ)).toMatchObject({ words: "by 12:00 Friday 6 November", day: "12:00 Friday 6 November" });
    expect(deadlineOf({ neededBy: startOfLocalDay("2026-11-06", TZ).toISOString() }, TZ)).toMatchObject({ words: "by the end of Thursday 5 November", day: "the end of Thursday 5 November" });
    expect(deadlineOf({ neededBy: null }, TZ)).toBeNull();
  });

  test("[CAP-2] a gap that starts at or after the deadline is too late; one before it is not", () => {
    const deadline = deadlineOf({ neededBy: atLocal("2026-11-06", 12, 0, TZ).toISOString() }, TZ);
    expect(tooLate(deadline, atLocal("2026-11-06", 11, 0, TZ))).toBe(false);
    expect(tooLate(deadline, atLocal("2026-11-06", 12, 0, TZ))).toBe(true);
    expect(tooLate(deadline, atLocal("2026-11-08", 7, 0, TZ))).toBe(true);
    expect(tooLate(null, atLocal("2026-12-25", 7, 0, TZ))).toBe(false);
  });
});
