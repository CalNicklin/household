import { ActorKind, BlockType, ConfirmAnswer, HandlerKind, ModeKind, type PlaceSessionsInput, type Routine, RoutineSessionStatus, TimerKind } from "@household/contracts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { acceptTimer } from "../coordinator/accept.ts";
import { gatherFacts } from "../planner/gather.ts";
import { placeWeek } from "../planner/sessions.ts";
import { testHousehold, type TestHousehold } from "../testing/household.ts";
import { agentTools } from "../testing/tools.ts";
import { atLocal, localDate } from "../time.ts";
import { screenView } from "../views/screen.ts";
import { weekView } from "../views/week.ts";
import { waitForJob } from "./launch.ts";

const TZ = "Europe/London";
const MON = "2026-11-02";
const NEXT_MON = "2026-11-09";

let h: TestHousehold;

beforeAll(async () => {
  h = await testHousehold();
});
afterAll(async () => h.close());

let messages = 0;
/** Tom asks for a routine (as the model reads it into the schedule tool), then a later message of his says yes: what the house says back. */
async function saveRoutine(what: string, times: number, minutes: number): Promise<string> {
  const asked = await agentTools(h.rt, "tom", { message: `rtn3-${++messages}` });
  await asked.call("schedule", { kind: HandlerKind.routine, what, when: {}, count: { times, per: "week" }, minutes });
  const yes = await agentTools(h.rt, "tom", { message: `rtn3-${++messages}` });
  const refs = yes.scope.inView.filter((i) => i.kind === HandlerKind.routine).map((i) => i.n);
  return (await yes.call("confirm", { refs, answer: ConfirmAnswer.save })).say;
}
const sessions = async (week: string) => h.rt.system("t").backlog.routineSessions({ from: week, to: week });
const tom = () => h.rt.as({ kind: ActorKind.person, person: "tom" });
let routines: Routine[] = [];
const onSundayToday = async () => (await screenView(h.rt, "tom", "2026-11-15")).blocks.filter((b) => b.id.startsWith("routine-session:"));
const onSunday = async () => (await weekView(h.rt, "tom")).days.find((d) => d.date === "2026-11-15")?.blocks.filter((b) => b.id.startsWith("routine-session:")) ?? [];

describe("RTN-3: each week, a routine's sessions are placed in its owner's free time", () => {
  test("[RTN-3] saying yes places this week's sessions at once, and the reply says when", async () => {
    const reply = await saveRoutine("Bike rides", 3, 60);
    expect(reply).toMatch(/^Saved as your routine: Bike rides\. Placed in your free time: [^.]+ at \d\d:\d\d, [^.]+ at \d\d:\d\d and [^.]+ at \d\d:\d\d\.$/);
    const placed = (await sessions(MON)).filter((s) => s.status === RoutineSessionStatus.placed);
    expect(placed).toHaveLength(3);
    expect(new Set(placed.map((s) => localDate(new Date(s.startsAt ?? ""), TZ))).size).toBe(3);
    // Never on top of anything in Tom's calendar.
    const facts = await gatherFacts(h.rt, MON, 7);
    const toms = facts.events.filter((e) => e.attendees.includes("tom") || e.away.includes("tom"));
    for (const s of placed) {
      expect(toms.filter((e) => e.start < (s.endsAt ?? "") && e.end > (s.startsAt ?? "")), s.startsAt ?? "").toEqual([]);
    }
  });

  test("[RTN-3] the sessions show on Week, on their days, as Tom's routine", async () => {
    const placed = (await sessions(MON)).filter((s) => s.status === RoutineSessionStatus.placed);
    const week = await weekView(h.rt, "priya");
    for (const s of placed) {
      const date = localDate(new Date(s.startsAt ?? ""), TZ);
      const block = week.days.find((d) => d.date === date)?.blocks.find((b) => b.id === `routine-session:${s.id}`);
      expect(block).toMatchObject({ type: BlockType.event, title: "Bike rides", detail: "Tom's routine · 60 min" });
    }
  });

  test("[RTN-3] a second save in the same week places only the new routine, never on top of the first", async () => {
    expect(await saveRoutine("Guitar practice", 7, 30)).toMatch(/^Saved as your routine: Guitar practice\. Placed in your free time: /);
    const all = (await sessions(MON)).filter((s) => s.status === RoutineSessionStatus.placed);
    expect(all.filter((s) => s.title === "Bike rides")).toHaveLength(3);
    const clashes = all.flatMap((a) => all.filter((b) => a.id !== b.id && (a.startsAt ?? "") < (b.endsAt ?? "") && (a.endsAt ?? "") > (b.startsAt ?? "")).map((b) => `${a.title} ${a.startsAt} / ${b.title} ${b.startsAt}`));
    expect(clashes).toEqual([]);
  });

  test("[RTN-3] on Monday morning the timer places the new week; what has no room shows on Today once, that day only", async () => {
    // Tom is away from Monday to Saturday next week, so only Sunday has room.
    routines = await h.rt.system("t").backlog.activeRoutines();
    await tom().household.setMode({ mode: ModeKind.away, startsAt: atLocal(NEXT_MON, 0, 0, TZ).toISOString(), endsAt: atLocal("2026-11-15", 0, 0, TZ).toISOString() });
    h.ports.clock.set(atLocal(NEXT_MON, 5, 30, TZ).toISOString());
    await waitForJob((await acceptTimer(h.rt, TimerKind.morningPlan, atLocal(NEXT_MON, 5, 30, TZ))).jobId);
    const next = await sessions(NEXT_MON);
    const placed = next.filter((s) => s.status === RoutineSessionStatus.placed);
    expect(placed.map((s) => [s.title, localDate(new Date(s.startsAt ?? ""), TZ)]).toSorted((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
      ["Bike rides", "2026-11-15"],
      ["Guitar practice", "2026-11-15"],
    ]);
    const unplaced = next.filter((s) => s.status === RoutineSessionStatus.unplaced);
    expect(unplaced.map((s) => s.title).toSorted((a, b) => a.localeCompare(b))).toEqual([...Array.from({ length: 2 }, () => "Bike rides"), ...Array.from({ length: 6 }, () => "Guitar practice")]);
    expect(unplaced.every((s) => !s.toldInChat)).toBe(true);
    // The timer again the same week places nothing twice.
    await waitForJob((await acceptTimer(h.rt, TimerKind.morningPlan, atLocal(NEXT_MON, 5, 31, TZ))).jobId);
    expect(await sessions(NEXT_MON)).toHaveLength(next.length);
    const today = (await screenView(h.rt, "tom", NEXT_MON)).blocks.filter((b) => b.id.startsWith("routine-unplaced:"));
    expect(today.map((b) => b.type === BlockType.event && [b.title, b.detail])).toEqual([
      ["No room for Bike rides this week", "2 sessions of Tom's routine aren't on this week."],
      ["No room for Guitar practice this week", "6 sessions of Tom's routine aren't on this week."],
    ]);
    // Said only to Tom, whose routines they are.
    expect((await screenView(h.rt, "priya", NEXT_MON)).blocks.filter((b) => b.id.startsWith("routine-unplaced:"))).toEqual([]);
    h.ports.clock.set(atLocal("2026-11-10", 9, 0, TZ).toISOString());
    expect((await screenView(h.rt, "tom", "2026-11-10")).blocks.filter((b) => b.id.startsWith("routine-unplaced:"))).toEqual([]);
  });

  test("[RTN-3] a day that becomes slow, sick or away after its sessions were placed shows none of them", async () => {
    expect(await onSunday()).toHaveLength(2);
    expect(await onSundayToday()).toHaveLength(2);
    await tom().household.setMode({ mode: ModeKind.sick, startsAt: atLocal("2026-11-15", 0, 0, TZ).toISOString(), endsAt: atLocal("2026-11-16", 0, 0, TZ).toISOString() });
    expect(await onSunday()).toEqual([]);
    expect(await onSundayToday()).toEqual([]);
  });

  test("[RTN-3] two placings at once place a routine's week once, and one that would land on top of another's sessions is turned back", async () => {
    const week = "2026-11-16";
    h.ports.clock.set(atLocal(week, 5, 0, TZ).toISOString());
    const api = h.rt.system("t");
    const [bike, guitar] = ["Bike rides", "Guitar practice"].map((t) => routines.find((r) => r.title === t));
    if (bike === undefined || guitar === undefined) throw new Error("routines missing");
    const write = (input: PlaceSessionsInput) => api.backlog.placeSessions(input);
    const both = await Promise.all([placeWeek(h.rt, [bike], h.ports.clock.now(), false, write), placeWeek(h.rt, [bike], h.ports.clock.now(), false, write)]);
    const bikes = (await sessions(week)).filter((s) => s.routine === bike.id);
    expect(bikes).toHaveLength(3);
    // Both say the same three times: the one that came second reads back what the first stored.
    const times = (i: number) => both[i]?.flatMap((p) => p.placed.map((x) => x.startsAt)) ?? [];
    expect(times(0)).toHaveLength(3);
    expect(times(1)).toEqual(times(0));
    const first = bikes[0];
    if (first?.startsAt === null || first?.startsAt === undefined || first.endsAt === null) throw new Error("no bike session");
    const onTop = { routine: guitar.id, startsAt: first.startsAt, endsAt: new Date(new Date(first.startsAt).getTime() + guitar.minutes * 60_000).toISOString() };
    expect(await write({ week, placed: [onTop], unplaced: [], toldInChat: false })).toEqual({ sessions: [], clashed: true });
    expect((await sessions(week)).filter((s) => s.routine === guitar.id)).toEqual([]);
  });

  test("[RTN-3] a placing turned back because another wrote on top of it meanwhile reads the week again and places afresh", async () => {
    const week = "2026-11-30";
    h.ports.clock.set(atLocal(week, 5, 0, TZ).toISOString());
    const guitar = routines.find((r) => r.title === "Guitar practice");
    if (guitar === undefined) throw new Error("routines missing");
    let tries = 0;
    const placed = await placeWeek(h.rt, [guitar], h.ports.clock.now(), false, async (input) => {
      tries++;
      return tries === 1 ? { sessions: [], clashed: true } : h.rt.system("t").backlog.placeSessions(input);
    });
    expect(tries).toBe(2);
    expect(placed.flatMap((p) => p.placed)).toHaveLength(7);
    expect((await sessions(week)).filter((s) => s.routine === guitar.id)).toHaveLength(7);
  });

  test("[RTN-3][PRV-1] placing takes only a Monday's week, times inside it, no more than the routine's times a week, and a job only for its own person", async () => {
    const week = "2026-11-23";
    const guitar = routines.find((r) => r.title === "Guitar practice");
    if (guitar === undefined) throw new Error("routines missing");
    const api = h.rt.system("t");
    const slot = { routine: guitar.id, startsAt: atLocal(week, 18, 0, TZ).toISOString(), endsAt: atLocal(week, 18, 30, TZ).toISOString() };
    await expect(api.backlog.placeSessions({ week: "2026-11-24", placed: [slot], unplaced: [], toldInChat: false })).rejects.toThrow(/starts on a Monday/);
    await expect(api.backlog.placeSessions({ week, placed: [{ ...slot, startsAt: atLocal("2026-12-07", 18, 0, TZ).toISOString(), endsAt: atLocal("2026-12-07", 19, 0, TZ).toISOString() }], unplaced: [], toldInChat: false })).rejects.toThrow(/inside its week/);
    await expect(api.backlog.placeSessions({ week, placed: [slot], unplaced: [{ routine: guitar.id, count: 7 }], toldInChat: false })).rejects.toThrow(/times a week/);
    await expect(api.backlog.placeSessions({ week, placed: [{ ...slot, endsAt: atLocal(week, 20, 0, TZ).toISOString() }], unplaced: [], toldInChat: false })).rejects.toThrow(/as long as its routine/);
    await expect(api.backlog.placeSessions({ week, placed: [{ ...slot, startsAt: atLocal("2026-11-30", 0, 0, TZ).toISOString(), endsAt: atLocal("2026-11-30", 0, 30, TZ).toISOString() }], unplaced: [], toldInChat: false })).rejects.toThrow(/inside its week/);
    const forPriya = h.rt.as({ kind: ActorKind.agent, job: "j1", onBehalfOf: "priya", message: "m1" });
    await expect(forPriya.backlog.placeOwnSessions({ week, placed: [slot], unplaced: [], toldInChat: true })).rejects.toThrow(/PRV-1/);
    expect(await sessions(week)).toEqual([]);
  });
});
