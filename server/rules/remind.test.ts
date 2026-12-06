import { type Person, PersonRole, Section } from "@household/contracts";
import { describe, expect, test } from "vitest";
import { atLocal } from "../time.ts";
import { isDue, reminderPeople, reminderSection } from "./remind.ts";

const TZ = "Europe/London";
const MON = "2026-11-02";
const TUE = "2026-11-03";
const at = (h: number, m = 0, date = MON) => atLocal(date, h, m, TZ);

const people: Person[] = [
  { id: "priya", name: "Priya", role: PersonRole.adult, nurseryDays: [] },
  { id: "tom", name: "Tom", role: PersonRole.adult, nurseryDays: [] },
  { id: "ivy", name: "Ivy", role: PersonRole.child, nurseryDays: [] },
];

describe("CAP-10: who a reminder is for", () => {
  test("[CAP-10] the screen names who it is for", () => {
    expect(reminderPeople({ for: ["tom", "priya"] }, people)).toBe("Priya & Tom");
  });
});

describe("CAP-10: where a reminder sits", () => {
  const tonight = { date: MON, time: "20:00" };
  test("[CAP-10] Later today until it is due, then Now", () => {
    expect(reminderSection(tonight, MON, at(19, 59), TZ)).toBe(Section.later);
    expect(isDue(tonight, at(19, 59), TZ)).toBe(false);
    expect(reminderSection(tonight, MON, at(20), TZ)).toBe(Section.now);
    expect(isDue(tonight, at(20), TZ)).toBe(true);
  });

  test("[CAP-10] with no time it is Later today all day and never due; tomorrow's is under Tomorrow", () => {
    expect(reminderSection({ date: MON, time: null }, MON, at(23, 59), TZ)).toBe(Section.later);
    expect(isDue({ date: MON, time: null }, at(23, 59), TZ)).toBe(false);
    expect(reminderSection({ date: TUE, time: "09:00" }, MON, at(14), TZ)).toBe(Section.tomorrow);
    expect(reminderSection({ date: "2026-11-06", time: null }, MON, at(14), TZ)).toBeNull();
  });
});
