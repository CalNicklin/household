import { Meridiem, PartOfDay, ReminderDay } from "@household/contracts";
import { describe, expect, test } from "vitest";
import { changeFromPhrase, listedReminders, matchReminders, saysWhich, whenFromPhrase, whichListed } from "./practice-reminders.ts";

const MON = "2026-11-02";
const TUE = "2026-11-03";
const WED = "2026-11-04";

describe("QA-9: the practice model reads a reminder's time into the typed fields, as a real model would", () => {
  test("[CAP-10] only what was said: a day, a clock time, a part of the day, or minutes from now", () => {
    expect(whenFromPhrase(null, MON)).toEqual({});
    expect(whenFromPhrase("later", MON)).toEqual({});
    expect(whenFromPhrase("tonight", MON)).toEqual({ day: ReminderDay.today, partOfDay: PartOfDay.tonight });
    expect(whenFromPhrase("tomorrow morning", MON)).toEqual({ day: ReminderDay.tomorrow, partOfDay: PartOfDay.morning });
    expect(whenFromPhrase("at 8:30pm", MON)).toEqual({ clock: { hour: 8, minute: 30, meridiem: Meridiem.pm } });
    expect(whenFromPhrase("on Wednesday at 7:30", MON)).toEqual({ day: WED, clock: { hour: 7, minute: 30 } });
    expect(whenFromPhrase("in half an hour", MON)).toEqual({ inMinutes: 30 });
    expect(whenFromPhrase("in 2 hours", MON)).toEqual({ inMinutes: 120 });
  });

  test("[CAP-10] a day that can't be settled is asked about; a date in digits is a day, never a clock time", () => {
    expect(whenFromPhrase("Wednesday 3 November", MON)).toBeNull();
    expect(whenFromPhrase("2026-11-04", MON)).toEqual({ day: WED });
    expect(whenFromPhrase("on 4 Nov 2026", MON)).toEqual({ day: WED });
  });

  test("[HOU-174] a change: typed as people type it on a phone; 'later today' takes the time off", () => {
    expect(changeFromPhrase("730", MON)).toEqual({ clock: { hour: 7, minute: 30 } });
    expect(changeFromPhrase("Thursday", MON)).toEqual({ day: "2026-11-05" });
    expect(changeFromPhrase("tomorrow at 8", MON)).toEqual({ day: ReminderDay.tomorrow, clock: { hour: 8, minute: 0 } });
    expect(changeFromPhrase("later today", MON)).toEqual({ day: ReminderDay.today, noTime: true });
    expect(changeFromPhrase("earlier", MON)).toEqual({});
  });
});

describe("HOU-174 / GT-4: the practice model picks reminders by their number In view", () => {
  const listed = listedReminders([
    { n: 1, line: "tomorrow (2026-11-03): Ring the dentist", about: false },
    { n: 2, line: "Wednesday 4 November (2026-11-04) at 07:30: Check BoyBoy's lunchtime nap", about: false },
    { n: 3, line: "Wednesday 4 November (2026-11-04) at 09:00: Check BoyBoy's lunchtime nap [repeats every Wednesday at 09:00]", about: false },
    { n: 4, line: "today (2026-11-02) at 20:00: Lock the shed (cancelled)", about: true },
  ]);

  test("[CAP-10][GT-14] each line reads back whole: day, date, time, words, closed and About; how often it repeats is not what it is about", () => {
    expect(listed[2]?.text).toBe("Check BoyBoy's lunchtime nap");
    expect(listed).toHaveLength(4);
    expect(listed[0]).toEqual({ n: 1, dayWords: "tomorrow", date: TUE, time: null, text: "Ring the dentist", closed: false, about: false });
    expect(listed[3]).toEqual({ n: 4, dayWords: "today", date: MON, time: "20:00", text: "Lock the shed", closed: true, about: true });
  });

  test("[CAP-10] a time, a day or the words narrow it; several that fit are all returned, so it asks", () => {
    const open = listed.filter((r) => !r.closed);
    expect(matchReminders(open, "the BoyBoy reminder", MON)).toHaveLength(2);
    expect(matchReminders(open, "the 9 o'clock BoyBoy reminder", MON).map((r) => r.time)).toEqual(["09:00"]);
    expect(matchReminders(open, "the 7:30 one", MON).map((r) => r.time)).toEqual(["07:30"]);
    expect(matchReminders(open, "tomorrow's reminder", MON).map((r) => r.text)).toEqual(["Ring the dentist"]);
    expect(matchReminders(open, "the swimming reminder", MON)).toEqual([]);
    expect(matchReminders(open, "my reminder", MON)).toHaveLength(3);
    expect(matchReminders(open, "BoyBoy reminder on Wednesday 4th", MON)).toHaveLength(2);
    expect(matchReminders(open, "the BoyBoy reminder on Tuesday 4 November", MON)).toEqual([]);
  });

  test("[CAP-10][HOU-177] the one looked at first, then one open fit, then the closed ones named; otherwise it asks", () => {
    expect(whichListed(listed, "that reminder", MON)).toEqual({ numbers: [4] });
    expect(whichListed(listed, "the 9 o'clock BoyBoy reminder", MON)).toEqual({ numbers: [3] });
    expect(whichListed(listed, "the BoyBoy reminder", MON)).toEqual({
      say: "Which one? 07:30 Wednesday 4 November: Check BoyBoy's lunchtime nap; 09:00 Wednesday 4 November: Check BoyBoy's lunchtime nap. Say its time or what it's about.",
    });
    expect(whichListed(listed.map((r) => ({ ...r, about: false })), "the shed reminder", MON)).toEqual({ numbers: [4] });
    expect(whichListed(listed, "the swimming reminder", MON)).toMatchObject({ say: expect.stringContaining("I couldn't tell which reminder you mean. Coming up: tomorrow: Ring the dentist; 07:30") });
    expect(whichListed([], "the BoyBoy reminder", MON)).toEqual({ say: "There are no reminders coming up." });
  });
});

describe("HOU-177: whether the words say which reminder", () => {
  test.each([
    ["the 9 o'clock BoyBoy reminder", true],
    ["the swimming reminder", true],
    ["Wednesday's reminder", true],
    ["the 9am one", true],
    ["that one", false],
    ["that reminder", false],
    ["the reminder", false],
  ])("[CAP-10] %s → %s", (words, says) => expect(saysWhich(words)).toBe(says));
});
