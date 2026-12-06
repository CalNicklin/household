import { ActorKind, BlockType, Channel, ConfirmAnswer, HandlerKind, RoutineSessionStatus, TimerKind } from "@household/contracts";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { acceptTimer } from "../coordinator/accept.ts";
import { testHousehold, type TestHousehold } from "../testing/household.ts";
import { agentTools } from "../testing/tools.ts";
import { atLocal, localDate } from "../time.ts";
import { screenView } from "../views/screen.ts";
import { weekView } from "../views/week.ts";
import { waitForJob } from "./launch.ts";
import { startMessageJob } from "./handle-message.ts";
import { sessionsToCalendars } from "./session-calendar.ts";

const TZ = "Europe/London";
const MON = "2026-11-02";
const NEXT_MON = "2026-11-09";
/** The weeks the four weeks from Monday 2 November touch. */
const WEEKS = [MON, NEXT_MON, "2026-11-16", "2026-11-23"];
/** A week not yet in reach when the routine is saved on Monday 2 November. */
const NEW_WEEK = "2026-11-30";
const TOMS = "tom@practice.home";

let h: TestHousehold;

beforeAll(async () => {
  h = await testHousehold();
});
afterAll(async () => h.close());

const sessions = async (week: string, to = week) => (await h.rt.system("t").backlog.routineSessions({ from: week, to })).filter((s) => s.status === RoutineSessionStatus.placed);
const byStart = <T extends { startsAt?: string | null; start?: string }>(xs: readonly T[]) => xs.toSorted((a, b) => (a.startsAt ?? a.start ?? "").localeCompare(b.startsAt ?? b.start ?? ""));
const timer = async (kind: TimerKind, at: Date) => waitForJob((await acceptTimer(h.rt, kind, at)).jobId);

describe("RTN-4: a placed session is put on its owner's own Google calendar, as an event the app made", () => {
  test("[RTN-4] saying yes puts the next four weeks' sessions on the owner's own calendar, each marked as made by the app, and nowhere else", async () => {
    // Tom asks for the routine (as the model reads it into the schedule tool); a later message of his says yes.
    const asked = await agentTools(h.rt, "tom", { message: "rtn4-ask" });
    await asked.call("schedule", { kind: HandlerKind.routine, what: "Bike rides", when: {}, count: { times: 3, per: "week" }, minutes: 60 });
    const yes = await agentTools(h.rt, "tom", { message: "rtn4-yes" });
    await yes.call("confirm", { refs: [yes.ref((i) => i.kind === HandlerKind.routine)], answer: ConfirmAnswer.save });
    // The yes leaves its job one thing to do once the reply has gone: put the sessions on their owners' calendars.
    expect(yes.scope.effects).toContainEqual({ type: "sessionsToCalendar" });
    expect(h.ports.calendar.madeByHouse(TOMS)).toEqual([]);
    await sessionsToCalendars(h.rt);
    const placed = byStart(await sessions(MON, WEEKS.at(-1)));
    expect(placed).toHaveLength(3 * WEEKS.length);
    const made = byStart(h.ports.calendar.madeByHouse(TOMS));
    expect(made.map((e) => [e.title, e.start, e.end, e.madeByHouse, e.session])).toEqual(placed.map((s) => ["Bike rides", s.startsAt, s.endsAt, true, s.id]));
    expect(made.every((e) => e.description === "Tom's routine · 60 min")).toBe(true);
    // Each session knows its event, so it is never made twice.
    expect(placed.map((s) => s.calendarEvent)).toEqual(made.map((e) => `${TOMS}/${e.eventId}`));
    // Not on Priya's calendar, nor the shared one.
    expect(h.ports.calendar.madeByHouse("priya@practice.home")).toEqual([]);
    expect(h.ports.calendar.madeByHouse("family@practice.home")).toEqual([]);
  });

  test("[RTN-4] on Today and Week a session shows once, as an event like any other", async () => {
    const week = await weekView(h.rt, "priya");
    const bikes = week.days.flatMap((d) => d.blocks).filter((b) => b.type === BlockType.event && b.title === "Bike rides");
    expect(bikes).toHaveLength(3);
  });

  test("[RTN-4] the hourly refresh makes no second event; one that couldn't be written is put there by the next run", async () => {
    await timer(TimerKind.hourlyRefresh, atLocal(MON, 8, 0, TZ));
    expect(h.ports.calendar.madeByHouse(TOMS)).toHaveLength(3 * WEEKS.length);

    // Next Monday's placing of the week that comes in: the first write fails (Google down, or the sign-in not yet allowing it).
    h.ports.clock.set(atLocal(NEXT_MON, 5, 30, TZ).toISOString());
    const add = vi.spyOn(h.ports.calendarWriter, "addSession").mockRejectedValueOnce(new Error("Google Calendar events.insert failed with HTTP 403"));
    await timer(TimerKind.morningPlan, atLocal(NEXT_MON, 5, 30, TZ));
    const next = await sessions(NEW_WEEK);
    expect(next).toHaveLength(3);
    expect(next.filter((s) => s.calendarEvent === null)).toHaveLength(1);
    add.mockRestore();
    h.ports.clock.set(atLocal(NEXT_MON, 6, 0, TZ).toISOString());
    await timer(TimerKind.hourlyRefresh, atLocal(NEXT_MON, 6, 0, TZ));
    expect((await sessions(NEW_WEEK)).filter((s) => s.calendarEvent === null)).toEqual([]);
    expect(h.ports.calendar.madeByHouse(TOMS)).toHaveLength(3 * WEEKS.length + 3);
  });

  test("[RTN-4][PRV-1] a session's event is kept once, and only the house's own jobs can record it", async () => {
    const [first] = await sessions(NEXT_MON);
    if (first === undefined) throw new Error("no session");
    const kept = first.calendarEvent;
    await h.rt.system("t").backlog.sessionOnCalendar({ session: first.id, calendarEvent: `${TOMS}/someone-elses` });
    expect((await sessions(NEXT_MON)).find((s) => s.id === first.id)?.calendarEvent).toBe(kept);
    const agent = h.rt.as({ kind: ActorKind.agent, job: "j1", onBehalfOf: "tom", message: "m1" });
    await expect(agent.backlog.sessionOnCalendar({ session: first.id, calendarEvent: `${TOMS}/x` })).rejects.toThrow(/only the system/);
  });

  test("[RTN-3][RTN-4] a session placed weeks ahead that something added to its owner's calendar since sits on top of shows nowhere and isn't put on the calendar", async () => {
    // Tom saves a swim while his calendar can't be written, so its sessions wait for the hourly refresh.
    const add = vi.spyOn(h.ports.calendarWriter, "addSession").mockRejectedValue(new Error("Google Calendar events.insert failed with HTTP 503"));
    const asked = await agentTools(h.rt, "tom", { message: "rtn4-swim-ask" });
    await asked.call("schedule", { kind: HandlerKind.routine, what: "Swim", when: {}, count: { times: 1, per: "week" }, minutes: 30 });
    const yes = await agentTools(h.rt, "tom", { message: "rtn4-swim-yes" });
    await yes.call("confirm", { refs: [yes.ref((i) => i.kind === HandlerKind.routine)], answer: ConfirmAnswer.save });
    await sessionsToCalendars(h.rt);
    add.mockRestore();
    const swims = (await sessions(NEXT_MON, NEW_WEEK)).filter((s) => s.title === "Swim");
    expect(swims.length).toBeGreaterThan(2);
    const later = swims.at(-1);
    if (later?.startsAt === null || later?.startsAt === undefined || later.endsAt === null) throw new Error("no swim");
    const date = localDate(new Date(later.startsAt), TZ);
    // Then a dentist's appointment goes in Tom's calendar on top of it, and the house reads the change.
    h.ports.calendar.upsert({ externalId: "g-swim-dentist", title: "Dentist", start: later.startsAt, end: later.endsAt, allDay: false, attendees: ["tom"], away: ["tom"], work: false, soloWithKids: null });
    const a = await h.rt.system("t").jobs.acceptMessage({ household: "practice", person: null, channel: Channel.webhook, text: "calendar changed", attachments: [{ kind: "calendar-change", resourceState: "exists" }], dedupeKey: "calendar:rtn3-swim", receivedAt: new Date().toISOString() });
    await startMessageJob(`job-${a.messageId}`, a.messageId);
    await waitForJob(`job-${a.messageId}`);
    await sessionsToCalendars(h.rt);
    const now = await sessions(NEXT_MON, NEW_WEEK);
    expect(now.find((s) => s.id === later.id)?.calendarEvent).toBeNull();
    // The other swims, with nothing on top of them, are on his calendar.
    expect(now.filter((s) => s.title === "Swim" && s.id !== later.id && new Date(s.endsAt ?? "") > h.ports.clock.now()).every((s) => s.calendarEvent !== null)).toBe(true);
    const shown = (await screenView(h.rt, "tom", date)).blocks.filter((b) => b.id === `routine-session:${later.id}`);
    expect(shown).toEqual([]);
  });
});
