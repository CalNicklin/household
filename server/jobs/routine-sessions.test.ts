import { ActorKind, BlockType, ModeKind, RoutineSessionStatus, TimerKind } from "@household/contracts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { acceptTimer } from "../coordinator/accept.ts";
import { gatherFacts } from "../planner/gather.ts";
import { testHousehold, type TestHousehold } from "../testing/household.ts";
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

const replyTo = async (a: { messageId: string }) => (await h.rt.system("t").jobs.replyFor({ id: a.messageId }))?.text ?? "";
const said = async (text: string, person = "tom") => replyTo(await h.sayAndWait(text, { person }));
const sessions = async (week: string) => h.rt.system("t").backlog.routineSessions({ from: week, to: week });

describe("RTN-3: each week, a routine's sessions are placed in its owner's free time", () => {
  test("[RTN-3] saying yes places this week's sessions at once, and the reply says when", async () => {
    await said("Schedule bike rides three times a week, about an hour");
    const reply = await said("yes");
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
    await said("schedule guitar practice every day, 30 minutes");
    expect(await said("yes")).toMatch(/^Saved as your routine: Guitar practice\. Placed in your free time: /);
    const all = (await sessions(MON)).filter((s) => s.status === RoutineSessionStatus.placed);
    expect(all.filter((s) => s.title === "Bike rides")).toHaveLength(3);
    const clashes = all.flatMap((a) => all.filter((b) => a.id !== b.id && (a.startsAt ?? "") < (b.endsAt ?? "") && (a.endsAt ?? "") > (b.startsAt ?? "")).map((b) => `${a.title} ${a.startsAt} / ${b.title} ${b.startsAt}`));
    expect(clashes).toEqual([]);
  });

  test("[RTN-3] on Monday morning the timer places the new week; what has no room shows on Today once, that day only", async () => {
    // Tom is away from Monday to Saturday next week, so only Sunday has room.
    await h.rt.as({ kind: ActorKind.person, person: "tom" }).household.setMode({ mode: ModeKind.away, startsAt: atLocal(NEXT_MON, 0, 0, TZ).toISOString(), endsAt: atLocal("2026-11-15", 0, 0, TZ).toISOString() });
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
    h.ports.clock.set(atLocal("2026-11-10", 9, 0, TZ).toISOString());
    expect((await screenView(h.rt, "tom", "2026-11-10")).blocks.filter((b) => b.id.startsWith("routine-unplaced:"))).toEqual([]);
  });
});
