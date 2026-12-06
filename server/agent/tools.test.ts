import { type AnswerRoutinesInput, type ChangeRoutinesInput, ContactRole, type DraftRoutinesInput, LongTool, RoutineAnswer, Weekday } from "@household/contracts";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { testHousehold, type TestHousehold } from "../testing/household.ts";
import { jobScope } from "./scope.ts";
import { houseTools } from "./tools.ts";

let h: TestHousehold;
beforeAll(async () => {
  h = await testHousehold({ jobs: false });
});
afterAll(async () => h.close());

/** Calls the tool the way the agent does, with the input a model chose. */
async function sitterBooked(input: { sitter: string; when: string }) {
  const scope = jobScope(h.rt, `job-${input.when}`, `msg-${input.when}`, "tom", "telegram");
  const execute = houseTools(scope).sitter_booked.execute;
  if (execute === undefined) throw new Error("sitter_booked has no execute");
  return { output: await execute(input, {}), scope };
}

async function shop(items: string[]) {
  const scope = jobScope(h.rt, `job-shop-${items.join("-")}`, `msg-shop-${items.join("-")}`, "priya", "app");
  const execute = houseTools(scope).shop.execute;
  if (execute === undefined) throw new Error("shop has no execute");
  return { output: await execute({ items }, {}), scope };
}

describe("PRO-2 through the real tool", () => {
  test("[PRO-2] 'Tuesday 3 November' (what the real model sent for \"Jess's doing Tuesday\") books Tuesday and clears Tuesday's warning", async () => {
    const { output, scope } = await sitterBooked({ sitter: "Jess", when: "Tuesday 3 November" });
    expect(output).toMatchObject({ booked: true, say: "Great, Jess is down for Tuesday 3 November." });
    const bookings = await h.rt.system("t").household.bookings({ role: ContactRole.sitter });
    expect(bookings.filter((b) => b.contact === "Jess").map((b) => b.date)).toEqual(["2026-11-03"]);
    expect(scope.effects.closeRefs).toEqual([{ ref: "sitter:2026-11-03", status: "done" }]);
  });

  test("[PRO-2] a day it can't read books nothing and asks which day, instead of booking today", async () => {
    const before = (await h.rt.system("t").household.bookings()).length;
    const { output, scope } = await sitterBooked({ sitter: "Marta", when: "next week sometime" });
    expect(output).toMatchObject({ booked: false, say: 'Which day is Marta doing? I couldn\'t tell from "next week sometime".' });
    expect((await h.rt.system("t").household.bookings()).length).toBe(before);
    expect(scope.effects.closeRefs).toEqual([]);
  });
});

describe("AUT-1 through the real tool", () => {
  test("[AUT-1] the shop tool says the item will go in the next shop, never that it is already in the basket", async () => {
    const { output, scope } = await shop(["bananas"]);
    expect(output).toMatchObject({ added: false, say: "I'll put bananas in the next shop. The home screen will show which product once it's in." });
    // The basket add happens afterwards, in the helper's own job.
    expect(scope.effects.long).toEqual([{ tool: LongTool.shop, requestId: expect.any(String), sku: null }]);
  });
});

describe("MOM-6 through the real tool", () => {
  test("[MOM-6] handing something over names the person it went to and guesses no pronoun for them", async () => {
    const item = (await h.rt.system("t").backlog.list())[0];
    if (item === undefined) throw new Error("practice backlog is empty");
    const scope = jobScope(h.rt, "job-hand-over", "msg-hand-over", "priya", "app");
    const execute = houseTools(scope).hand_over.execute;
    if (execute === undefined) throw new Error("hand_over has no execute");
    const output = await execute({ ref: `backlog:${item.id}`, to: "Tom" }, {});
    expect(output).toMatchObject({ say: "Okay, Tom has it now, with one message about it." });
    expect(JSON.stringify(output)).not.toMatch(/\b(he|she|him|her|his|hers|they|them|their)\b/i);
    expect(scope.effects.notify.map((n) => n.person)).toEqual(["tom"]);
  });
});

const idOf = (output: unknown) => z.object({ id: z.string() }).parse(output).id;

describe("CAP-1 through the real tool", () => {
  test("[CAP-1] one message that lists two jobs captures both; a retried job, even worded differently, writes each once", async () => {
    const scope = jobScope(h.rt, "job-two-jobs", "msg-two-jobs", "priya", "app");
    const execute = houseTools(scope).capture.execute;
    if (execute === undefined) throw new Error("capture has no execute");
    const gate = idOf(await execute({ text: "Fix the gate" }, {}));
    const shed = await execute({ text: "Paint the shed" }, {});
    expect(shed).toMatchObject({ say: "Added to the backlog: Paint the shed." });
    expect(idOf(shed)).not.toBe(gate);
    // DBOS re-runs the agent step: a fresh scope for the same message, and the model words it anew.
    const retry = jobScope(h.rt, "job-two-jobs", "msg-two-jobs", "priya", "app");
    const again = houseTools(retry).capture.execute;
    if (again === undefined) throw new Error("capture has no execute");
    expect(idOf(await again({ text: "Fix the garden gate" }, {}))).toBe(gate);
    expect(idOf(await again({ text: "Paint the shed, please" }, {}))).toBe(idOf(shed));
    const mine = (await h.rt.system("t").backlog.list()).filter((i) => i.text === "Fix the gate" || i.text === "Paint the shed");
    expect(mine.map((i) => i.text).sort()).toEqual(["Fix the gate", "Paint the shed"]);
  });
});

describe("CAP-1 through the real tool, captures in parallel", () => {
  test("[CAP-1] two captures the model makes at once for one message both reach the Backlog", async () => {
    const scope = jobScope(h.rt, "job-parallel", "msg-parallel", "priya", "app");
    const execute = houseTools(scope).capture.execute;
    if (execute === undefined) throw new Error("capture has no execute");
    const [a, b] = await Promise.all([execute({ text: "Oil the hinges" }, {}), execute({ text: "Sweep the path" }, {})]);
    expect(idOf(a)).not.toBe(idOf(b));
    const texts = (await h.rt.system("t").backlog.list()).map((i) => i.text);
    expect(texts).toEqual(expect.arrayContaining(["Oil the hinges", "Sweep the path"]));
    // A retry of the same job finds both again and writes nothing new.
    const before = (await h.rt.system("t").backlog.list()).length;
    const retry = houseTools(jobScope(h.rt, "job-parallel", "msg-parallel", "priya", "app")).capture.execute;
    if (retry === undefined) throw new Error("capture has no execute");
    const again = [idOf(await retry({ text: "Oil the hinges" }, {})), idOf(await retry({ text: "Sweep the path" }, {}))];
    expect(again.sort()).toEqual([idOf(a), idOf(b)].sort());
    expect((await h.rt.system("t").backlog.list()).length).toBe(before);
  });
});

/** RTN-1: Priya's tools, from her message `n`. */
const priyasTools = (n: number) => houseTools(jobScope(h.rt, `job-one-${n}`, `msg-one-${n}`, "priya", "app"));

/** RTN-1: the routine tools as the agent calls them, with the typed input a model chose, from Tom's message `n`. */
const routineTools = (n: number) => houseTools(jobScope(h.rt, `job-routine-${n}`, `msg-routine-${n}`, "tom", "app"));
async function draftRoutines(input: DraftRoutinesInput, n: number) {
  const execute = routineTools(n).draft_routines.execute;
  if (execute === undefined) throw new Error("draft_routines has no execute");
  return execute(input, {});
}
async function changeRoutines(input: ChangeRoutinesInput, n: number) {
  const execute = routineTools(n).change_routines.execute;
  if (execute === undefined) throw new Error("change_routines has no execute");
  return execute(input, {});
}
async function answerRoutines(input: AnswerRoutinesInput, n: number) {
  const execute = routineTools(n).answer_routines.execute;
  if (execute === undefined) throw new Error("answer_routines has no execute");
  return execute(input, {});
}

describe("RTN-1 through the real tools, with the parts a model reads from Cal's own messages", () => {
  test("[RTN-1] a photo of a training plan, then 'Workout takes about 40 mins. Mum should be about 1.5hrs 2 x per week. Working in is everyday.' and 'I can’t do MTB on tue or Thursdays'", async () => {
    // What a model reads from the plan: names only, except Workout's 3 a week. The rest is assumed, and said to be.
    const drafted = await draftRoutines({ routines: [{ title: "Workout", timesPerWeek: 3 }, { title: "MTB" }, { title: "Working in" }, { title: "Family walks" }, { title: "Run" }, { title: "Fingerboard" }] }, 1);
    expect(drafted).toMatchObject({
      drafted: [
        { routine: 1, title: "Workout", readBack: "3 times a week, 30 min", assumed: ["minutes"] },
        { routine: 2, title: "MTB", readBack: "once a week, 30 min", assumed: ["timesPerWeek", "minutes"] },
        { routine: 3, title: "Working in" },
        { routine: 4, title: "Family walks" },
        { routine: 5, title: "Run" },
        { routine: 6, title: "Fingerboard" },
      ],
    });

    // Three changes in one message: one call, three entries ("Mum" is MTB, number 2).
    const three = await changeRoutines({ changes: [{ routine: 1, minutes: 40 }, { routine: 2, timesPerWeek: 2, minutes: 90 }, { routine: 3, timesPerWeek: 7 }] }, 2);
    expect(three).toMatchObject({
      changed: [
        { routine: 1, title: "Workout", readBack: "3 times a week, 40 min" },
        { routine: 2, title: "MTB", readBack: "twice a week, 1 h 30 min" },
        { routine: 3, title: "Working in", readBack: "every day, 30 min" },
      ],
      say: "Changed: Workout, 3 times a week, 40 min; MTB, twice a week, 1 h 30 min; Working in, every day, 30 min. Shall I save them, or is there anything to change?",
    });

    // Days off: the other five days, still twice a week.
    const days = await changeRoutines({ changes: [{ routine: 2, days: [Weekday.mon, Weekday.wed, Weekday.fri, Weekday.sat, Weekday.sun] }] }, 3);
    expect(days).toMatchObject({ changed: [{ title: "MTB", readBack: "twice a week, 1 h 30 min, not Tuesdays or Thursdays" }] });

    // A number that isn't waiting: that change alone isn't made; the others are, the model is told which there are, and the person is asked.
    const wrong = await changeRoutines({ changes: [{ routine: 9, minutes: 20 }, { routine: 6, minutes: 20 }] }, 4);
    expect(wrong).toEqual({
      changed: [{ routine: 6, title: "Fingerboard", readBack: "once a week, 20 min", notes: [], unchanged: false }],
      error: "No routine numbered 9 is waiting, so that change wasn't made. Waiting: 1. Workout; 2. MTB; 3. Working in; 4. Family walks; 5. Run; 6. Fingerboard. Ask which one they meant.",
      say: "Changed: Fingerboard, once a week, 20 min. Which one did you mean for the other change? Workout, MTB, Working in, Family walks, Run or Fingerboard.",
    });

    // Two entries for one routine are one change, worked out together: never 3 a week on 1 day.
    const twice = await changeRoutines({ changes: [{ routine: 4, days: [Weekday.sat] }, { routine: 4, timesPerWeek: 3 }] }, 6);
    expect(twice).toMatchObject({ changed: [{ routine: 4, title: "Family walks", readBack: "once a week, 30 min, Saturdays" }] });
    // A change to what it already is changes nothing, and says so rather than "Changed".
    const same = await changeRoutines({ changes: [{ routine: 2, timesPerWeek: 2 }] }, 7);
    expect(same).toMatchObject({ say: "Nothing changed: MTB is still twice a week, 1 h 30 min, not Tuesdays or Thursdays. Shall I save them, or is there anything to change?" });
    // Several numbers that aren't waiting are said as several.
    const wrongs = await changeRoutines({ changes: [{ routine: 9, minutes: 20 }, { routine: 10, minutes: 25 }] }, 8);
    expect(wrongs).toMatchObject({ changed: [], error: "No routines numbered 9 and 10 are waiting, so those changes weren't made. Waiting: 1. Workout; 2. MTB; 3. Working in; 4. Family walks; 5. Run; 6. Fingerboard. Ask which one they meant." });

    // Yes: saved, and this week's sessions placed: MTB twice, never on a Tuesday or Thursday; the week not piled onto one day.
    const saved = await answerRoutines({ answer: RoutineAnswer.save }, 9);
    expect(saved).toMatchObject({ saved: true, answered: 6 });
    const sessions = (await h.rt.system("t").backlog.routineSessions({ from: "2026-11-02", to: "2026-11-02" })).filter((s) => s.owner === "tom" && s.startsAt !== null);
    const mtb = sessions.filter((s) => s.title === "MTB").map((s) => new Date(s.startsAt ?? "").getUTCDay());
    expect(mtb).toHaveLength(2);
    expect(mtb.some((d) => d === 2 || d === 4)).toBe(false);
    const perDay = new Map<string, number>();
    for (const s of sessions) perDay.set((s.startsAt ?? "").slice(0, 10), (perDay.get((s.startsAt ?? "").slice(0, 10)) ?? 0) + 1);
    expect(Math.max(...perDay.values())).toBeLessThanOrEqual(4);
  });

  test("[RTN-1] with one routine waiting, a change is to it, whatever number the model gave", async () => {
    const draft = priyasTools(1).draft_routines.execute;
    const change = priyasTools(2).change_routines.execute;
    if (draft === undefined || change === undefined) throw new Error("no execute");
    await draft({ routines: [{ title: "Yoga" }] }, {});
    expect(await change({ changes: [{ routine: 3, minutes: 60 }] }, {})).toMatchObject({ changed: [{ routine: 1, title: "Yoga", readBack: "once a week, 1 hour" }] });
  });

  test("[RTN-1] with one routine waiting, changes naming two different numbers aren't folded into it: the house asks which", async () => {
    const draft = priyasTools(3).draft_routines.execute;
    const change = priyasTools(4).change_routines.execute;
    if (draft === undefined || change === undefined) throw new Error("no execute");
    await draft({ routines: [{ title: "Pilates" }] }, {});
    expect(await change({ changes: [{ routine: 1, minutes: 40 }, { routine: 2, minutes: 90 }] }, {})).toMatchObject({ changed: [{ routine: 1, title: "Pilates", readBack: "once a week, 40 min" }], say: "Changed: Pilates, once a week, 40 min. Which one did you mean for the other change? Pilates." });
  });
});
