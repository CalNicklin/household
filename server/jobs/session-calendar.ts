import { RoutineSessionStatus } from "@household/contracts";
import { ownCalendars, sessionDetail, weeksAhead } from "../planner/sessions.ts";
import { modeOn } from "../rules/day.ts";
import { sessionClashes } from "../rules/sessions.ts";
import type { Runtime } from "../runtime.ts";
import { addLocalDays, localDate, startOfLocalDay } from "../time.ts";

export type SessionsToCalendars = { written: number; failed: number; noCalendar: number };

/**
 * RTN-4: the next four weeks' placed routine sessions, each put once on its owner's own calendar as an event the
 * house made, unless its day has become a day off or something now sits on top of it (CalendarWriter, which can do nothing else). A session already there, or already over, is
 * left alone. Its owner has no calendar of their own the house reads, or more than one: it stays on Today and Week only. One that can't
 * be written (Google down, or the calendar's sign-in not yet allowing it) is logged, and the next run
 * (the hourly refresh) tries again; it never stops a plan.
 */
export async function sessionsToCalendars(rt: Runtime): Promise<SessionsToCalendars> {
  const api = rt.system("sessions-to-calendar");
  const now = rt.ports.clock.now();
  const weeks = weeksAhead(localDate(now, rt.timeZone));
  const due = (await api.backlog.routineSessions({ from: weeks[0] ?? "", to: weeks.at(-1) ?? "" })).filter(
    (s) => s.status === RoutineSessionStatus.placed && s.calendarEvent === null && s.startsAt !== null && s.endsAt !== null && new Date(s.endsAt) > now,
  );
  const out: SessionsToCalendars = { written: 0, failed: 0, noCalendar: 0 };
  if (due.length === 0) return out;
  const people = await api.household.people();
  // RTN-3: one whose day has since become slow, sick or away, or that something added to its owner's
  // calendar since sits on top of, isn't put there (nor shown on Today and Week).
  const span = { from: startOfLocalDay(weeks[0] ?? "", rt.timeZone).toISOString(), to: startOfLocalDay(addLocalDays(weeks.at(-1) ?? "", 7), rt.timeZone).toISOString() };
  const events = await api.calendar.between(span);
  const modes = await api.household.modesBetween(span);
  for (const s of due) {
    if (sessionClashes(s, events) || modeOn({ modes, timeZone: rt.timeZone }, localDate(new Date(s.startsAt ?? ""), rt.timeZone), now) !== null) continue;
    // With two calendars of their own, which is theirs for sessions isn't known: the log says why.
    const own = ownCalendars(rt, s.owner);
    const calendarId = own.length === 1 ? own[0] : undefined;
    if (calendarId === undefined) {
      if (own.length > 1) console.warn(JSON.stringify({ event: "routine-calendar-ambiguous", owner: s.owner, calendars: own.length }));
      out.noCalendar += 1;
      continue;
    }
    try {
      const { eventId } = await rt.ports.calendarWriter.addSession(calendarId, { session: s.id, title: s.title, detail: sessionDetail(s, people), startsAt: s.startsAt ?? "", endsAt: s.endsAt ?? "" });
      await api.backlog.sessionOnCalendar({ session: s.id, calendarEvent: `${calendarId}/${eventId}` });
      out.written += 1;
    } catch (error) {
      out.failed += 1;
      console.warn(JSON.stringify({ event: "routine-calendar-write-failed", session: s.id, error: error instanceof Error ? error.message : String(error) }));
    }
  }
  return out;
}
