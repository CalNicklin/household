import { RoutineSessionStatus } from "@household/contracts";
import { sessionDetail, weeksAhead } from "../planner/sessions.ts";
import type { Runtime } from "../runtime.ts";
import { localDate } from "../time.ts";

export type SessionsToCalendars = { written: number; failed: number; noCalendar: number };

/**
 * RTN-4: the next four weeks' placed routine sessions, each put once on its owner's own calendar as an event the
 * house made (CalendarWriter, which can do nothing else). A session already there, or already over, is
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
  for (const s of due) {
    // A person's own calendar: never the shared one, nor anyone else's. With two (a work one, say),
    // which is theirs for sessions isn't known: they stay in the app, and the log says why.
    const own = rt.ports.calendar.calendars.filter((c) => c.owner === s.owner);
    const calendar = own.length === 1 ? own[0] : undefined;
    if (calendar === undefined) {
      if (own.length > 1) console.warn(JSON.stringify({ event: "routine-calendar-ambiguous", owner: s.owner, calendars: own.length }));
      out.noCalendar += 1;
      continue;
    }
    try {
      const { eventId } = await rt.ports.calendarWriter.addSession(calendar.calendarId, { session: s.id, title: s.title, detail: sessionDetail(s, people), startsAt: s.startsAt ?? "", endsAt: s.endsAt ?? "" });
      await api.backlog.sessionOnCalendar({ session: s.id, calendarEvent: `${calendar.calendarId}/${eventId}` });
      out.written += 1;
    } catch (error) {
      out.failed += 1;
      console.warn(JSON.stringify({ event: "routine-calendar-write-failed", session: s.id, error: error instanceof Error ? error.message : String(error) }));
    }
  }
  return out;
}
