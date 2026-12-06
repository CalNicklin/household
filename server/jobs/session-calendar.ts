import { RoutineSessionStatus } from "@household/contracts";
import { sessionDetail } from "../planner/sessions.ts";
import { weekOf } from "../rules/sessions.ts";
import type { Runtime } from "../runtime.ts";
import { localDate } from "../time.ts";

export type SessionsToCalendars = { written: number; failed: number; noCalendar: number };

/**
 * RTN-4: this week's placed routine sessions, each put once on its owner's own calendar as an event the
 * house made (CalendarWriter, which can do nothing else). A session already there, or already over, is
 * left alone. Its owner has no calendar the house reads: it stays on Today and Week only. One that can't
 * be written (Google down, or the calendar's sign-in not yet allowing it) is logged, and the next run
 * (the hourly refresh) tries again; it never stops a plan.
 */
export async function sessionsToCalendars(rt: Runtime): Promise<SessionsToCalendars> {
  const api = rt.system("sessions-to-calendar");
  const now = rt.ports.clock.now();
  const week = weekOf(localDate(now, rt.timeZone));
  const due = (await api.backlog.routineSessions({ from: week, to: week })).filter(
    (s) => s.status === RoutineSessionStatus.placed && s.calendarEvent === null && s.startsAt !== null && s.endsAt !== null && new Date(s.endsAt) > now,
  );
  const out: SessionsToCalendars = { written: 0, failed: 0, noCalendar: 0 };
  if (due.length === 0) return out;
  const people = await api.household.people();
  for (const s of due) {
    // A person's own calendar: never the shared one, nor anyone else's.
    const calendar = rt.ports.calendar.calendars.find((c) => c.owner === s.owner);
    if (calendar === undefined) {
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
