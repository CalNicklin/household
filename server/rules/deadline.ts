/**
 * HOU-178 (CAP-2): when an item is needed by. The model reads it from the person's words when the item is
 * added ("by Friday lunchtime" is Friday at midday) into typed fields; code turns those into one instant,
 * stored on the item. Nothing here ever reads an item's text.
 */
import type { BacklogItem, When } from "@household/contracts";
import { addLocalDays, atLocal, localDate, localTime, longDate, startOfLocalDay } from "../time.ts";
import { resolveWhen } from "./when.ts";

/**
 * The instant it is needed by, and how the house says it: `words` ("by 12:00 Friday 6 November") and
 * `day`, the part after "by" ("the end of Thursday 5 November"), for "before …".
 */
export type Deadline = { at: Date; words: string; day: string };

/** The part of a `When` a deadline takes: its last day, and a time on it if one was said. */
export type NeededBy = Pick<When, "on" | "at" | "part">;

/**
 * The instant a deadline the model read means: the time on its day when one was said, otherwise the end
 * of that day ("by Friday" is all of Friday). A day or time already gone is a problem, worded for the person.
 */
export function neededByAt(when: NeededBy, now: Date, timeZone: string): { ok: true; at: Date } | { ok: false; error: string } {
  const resolved = resolveWhen(when, now, timeZone);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  const { date, time } = resolved.when;
  if (time === null) return { ok: true, at: startOfLocalDay(addLocalDays(date, 1), timeZone) };
  return { ok: true, at: atLocal(date, Number(time.slice(0, 2)), Number(time.slice(3, 5)), timeZone) };
}

/** The item's deadline as the house says it, or null when it has none. */
export function deadlineOf(item: Pick<BacklogItem, "neededBy">, timeZone: string): Deadline | null {
  if (item.neededBy === null) return null;
  const at = new Date(item.neededBy);
  const time = localTime(at, timeZone);
  const date = localDate(at, timeZone);
  const day = time === "00:00" ? `the end of ${longDate(addLocalDays(date, -1))}` : `${time} ${longDate(date)}`;
  return { at, words: `by ${day}`, day };
}

/** Whether a gap starting at `start` is too late for the item: at or after its deadline. */
export function tooLate(deadline: Deadline | null, start: Date): boolean {
  return deadline !== null && start.getTime() >= deadline.at.getTime();
}
