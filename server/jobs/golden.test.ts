import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { ActionKind, AttachmentKind, type Block, BlockType, Channel, TimerKind } from "@household/contracts";
import { z } from "zod";
import { afterAll, describe, expect, test } from "vitest";
import { accept, acceptTimer } from "../coordinator/accept.ts";
import { testHousehold, type TestHousehold } from "../testing/household.ts";
import { atLocal } from "../time.ts";
import { screenView } from "../views/screen.ts";
import { waitForJob } from "./launch.ts";

/**
 * GT-1: every reply a scripted corpus of messages and taps gets through the real message path on the
 * practice model, and every message the house sends because of them, pinned in `golden.json`. A change
 * to how the agent's tools are built must keep these byte-identical; any exception is listed in its PR
 * with the reason. `GOLDEN_UPDATE=1` rewrites the file (only ever on purpose, and the diff reviewed).
 */

const TZ = "Europe/London";
const MON = "2026-11-02";
const FILE = new URL("./golden.json", import.meta.url);
const UPDATE = process.env["GOLDEN_UPDATE"] === "1";

/** A card on someone's Today screen, by its type and words in its title. */
type Target = { type: BlockType; title?: string; date?: string };
type Step =
  | { say: string; person?: string; channel?: Channel; about?: Target }
  | { tap: Target; action: ActionKind; value?: string; person?: string }
  | { email: { from: string; subject: string; text: string }; person?: string }
  | { clock: string; date?: string }
  | { timer: TimerKind; date?: string; clock: string };
type Scene = { name: string; steps: Step[] };

const SCREWFIX = {
  from: "Screwfix <orders@screwfix.com>",
  subject: "Your Screwfix order is confirmed",
  text: "Thanks for your order SF-88231. Arriving Thursday 5 November between 8am and 1pm. Someone needs to be in to sign for it. 2x LED bulbs, 1x drill bits",
};

const routing = z.object({ phrases: z.array(z.object({ text: z.string(), expect: z.array(z.array(z.string())) })) }).parse(JSON.parse(readFileSync(new URL("../../practice/phrases/routing.json", import.meta.url), "utf8")));
const routed = (tools: readonly string[]) => routing.phrases.filter((p) => p.expect.some((seq) => seq.some((t) => tools.includes(t)))).map((p): Step => ({ say: p.text }));

const SCENES: Scene[] = [
  {
    name: "capture, shop, lists and what now",
    steps: [
      { clock: "14:00" },
      ...routed(["add:backlog", "add:shop", "add:list-item", "look:day", "look:one-thing"]),
      {
        say: "add wrapping paper to the christmas presents list",
        person: "tom",
      },
      { say: "add Wrapping paper to the christmas presents list" },
    ],
  },
  {
    name: "reminders",
    steps: [
      { clock: "14:00" },
      { say: "remind me tomorrow at 10 to ring the dentist" },
      { say: "remind me on Wednesday at 9 to check BoyBoy's lunchtime nap" },
      ...routed(["schedule:reminder", "change:reminder", "remove:reminder"]),
      {
        say: "remind me on Wednesday morning to check BoyBoy's lunchtime nap",
        person: "tom",
      },
      {
        say: "remind me on Wednesday at 7:30 to check BoyBoy's lunchtime nap",
        person: "tom",
      },
      { say: "make the BoyBoy reminder 7:15", person: "tom" },
      { say: "cancel the 9 o'clock BoyBoy reminder", person: "tom" },
      { say: "cancel the swimming reminder" },
      { say: "remind me tonight to lock the shed" },
      {
        tap: { type: BlockType.reminder, title: "Lock the shed" },
        action: ActionKind.retime,
        value: "21:15",
      },
      {
        tap: { type: BlockType.reminder, title: "Lock the shed" },
        action: ActionKind.retime,
        value: "13:00",
      },
      {
        tap: { type: BlockType.reminder, title: "Lock the shed" },
        action: ActionKind.done,
      },
      { say: "remind me at 6pm to water the plants" },
      {
        say: "cancel that reminder",
        about: { type: BlockType.reminder, title: "Water the plants" },
      },
      { say: "remind me in an hour to take the bread out", person: "tom" },
      { say: "remind me on Tuesday 4 November to post the card" },
      { timer: TimerKind.reminders, clock: "15:15" },
      { timer: TimerKind.reminders, date: "2026-11-03", clock: "10:00" },
    ],
  },
  {
    name: "modes",
    steps: [
      { clock: "07:12" },
      ...routed(["schedule:day-status"]),
      { say: "slow day", person: "tom", channel: Channel.telegram },
      { say: "keep the slow day going until tomorrow" },
      { say: "back to normal" },
      {
        say: "we're away this weekend",
        person: "tom",
        channel: Channel.telegram,
      },
      { say: "slow day" },
      { say: "back to normal" },
      { say: "we're away from Saturday until Monday" },
      { say: "we're not away from Saturday until Monday after all" },
    ],
  },
  {
    name: "the moment, hand-over and the sitter",
    steps: [
      { clock: "07:12" },
      { say: "if I do one thing, what should it be?" },
      { say: "Tom can do it", about: { type: BlockType.backlogPick } },
      {
        say: "move this to tomorrow",
        about: { type: BlockType.event, title: "Bins out" },
      },
      { say: "we need to fix the fence" },
      { say: "Jess's doing Tuesday", person: "tom", channel: Channel.telegram },
      ...routed(["schedule:booking"]),
      { say: "what should I do now?" },
      { tap: { type: BlockType.backlogPick }, action: ActionKind.notToday },
      { say: "what should I do now?" },
      { say: "done", about: { type: BlockType.backlogPick } },
      { say: "not today", about: { type: BlockType.backlogPick } },
      { tap: { type: BlockType.suggestion }, action: ActionKind.accept },
      { timer: TimerKind.bins, clock: "19:00" },
      { timer: TimerKind.deliveries, date: "2026-11-03", clock: "07:30" },
    ],
  },
  {
    name: "routines",
    steps: [
      { clock: "14:00" },
      {
        say: "Schedule guitar practice, three times a week, about 30 minutes",
        person: "tom",
      },
      { say: "make it four times a week", person: "tom" },
      { say: "evenings only", person: "tom" },
      { say: "yes", person: "tom" },
      { say: "save them", person: "tom" },
      {
        say: "I want to get out on my bike twice a week when it's dry, 2 hours and play guitar every day for 20 minutes",
        person: "tom",
      },
      { say: "make it 45 minutes", person: "tom" },
      { say: "call it long ride", person: "tom" },
      { say: "bike at weekends", person: "tom" },
      { say: "guitar 30 minutes", person: "tom" },
      { say: "looks good", person: "tom" },
      { say: "schedule yoga once a week", person: "tom" },
      { say: "no, forget it", person: "tom" },
      { say: "make it twice a week", person: "tom" },
      { say: "schedule piano twice a week", person: "tom" },
      { say: "yes, but evenings only", person: "tom" },
      { say: "no", person: "tom" },
      ...routed(["schedule:routine"]),
      { say: "no" },
      { say: "remind me to practise guitar tonight", person: "tom" },
      { say: "fix the bike's brakes", person: "tom" },
      { timer: TimerKind.morningPlan, date: "2026-11-03", clock: "05:30" },
    ],
  },
  {
    name: "an order email",
    steps: [
      { clock: "09:00" },
      { email: SCREWFIX },
      {
        email: {
          from: "Ocado <orders@ocado.com>",
          subject: "Your Ocado delivery is booked",
          text: "Your delivery is booked for Wednesday 4 November, 6pm-7pm. 32 items.",
        },
      },
    ],
  },
];

const golden: Record<string, string[]> = (() => {
  try {
    return z.record(z.string(), z.array(z.string())).parse(JSON.parse(readFileSync(FILE, "utf8")));
  } catch {
    return {};
  }
})();
const captured: Record<string, string[]> = {};
afterAll(() => {
  if (UPDATE) writeFileSync(FILE, `${JSON.stringify(captured, null, 2)}\n`);
});

const at = (date: string, clock: string) => {
  const [hour, minute] = clock.split(":").map(Number);
  return atLocal(date, hour ?? 0, minute ?? 0, TZ);
};

async function find(h: TestHousehold, person: string, target: Target): Promise<string> {
  const blocks = (await screenView(h.rt, person, target.date ?? MON)).blocks;
  const block = blocks.find((b): b is Extract<Block, { ref: string }> => b.type === target.type && "ref" in b && (target.title === undefined || ("title" in b && b.title.includes(target.title))));
  return block?.ref ?? `missing:${target.type}:${target.title ?? ""}`;
}

/** One step, run as the app or a timer would, and what it said: the reply and every message sent because of it. */
async function run(h: TestHousehold, day: { date: string }, step: Step): Promise<string[]> {
  const before = h.ports.messenger.sent.length;
  const lines: string[] = [];
  // Each message a minute after the last, as people send them: what was said first is listed first.
  if (!("clock" in step)) h.ports.clock.set(new Date(h.ports.clock.now().getTime() + 60_000), true);
  let messageId: string | null = null;
  if ("clock" in step && !("timer" in step)) {
    if (step.date !== undefined) day.date = step.date;
    h.ports.clock.set(at(day.date, step.clock), true);
    return [];
  }
  if ("timer" in step) {
    h.ports.clock.set(at(step.date ?? day.date, step.clock), true);
    await waitForJob((await acceptTimer(h.rt, step.timer, h.ports.clock.now())).jobId);
    lines.push(`@ ${step.timer} ${step.date ?? day.date} ${step.clock}`);
  } else if ("email" in step) {
    const a = await accept(h.rt, {
      household: h.env.HOUSEHOLD_ID,
      person: step.person ?? "priya",
      channel: Channel.email,
      text: `From: ${step.email.from} | Subject: ${step.email.subject} | ${step.email.text}`,
      attachments: [{ kind: AttachmentKind.email, orderLike: true }],
      dedupeKey: `golden:${randomUUID()}`,
      receivedAt: h.ports.clock.now().toISOString(),
    });
    await h.wait(a);
    messageId = a.messageId;
    lines.push(`> ${step.person ?? "priya"} (email): ${step.email.subject}`);
  } else if ("tap" in step) {
    const person = step.person ?? "priya";
    const ref = await find(h, person, step.tap);
    const a = await h.tap(ref, step.action, {
      person,
      ...(step.value === undefined ? {} : { value: step.value }),
    });
    await h.wait(a);
    messageId = a.messageId;
    lines.push(`> ${person} taps ${step.action}${step.value === undefined ? "" : ` ${step.value}`} on ${step.tap.type}${ref.startsWith("missing:") ? " (none on screen)" : ""}`);
  } else {
    const person = step.person ?? "priya";
    const about = step.about === undefined ? undefined : await find(h, person, step.about);
    const a = await h.sayAndWait(step.say, {
      person,
      ...(step.channel === undefined ? {} : { channel: step.channel }),
      ...(about === undefined ? {} : { ref: about }),
    });
    messageId = a.messageId;
    lines.push(`> ${person}${step.channel === undefined ? "" : ` (${step.channel})`}${step.about === undefined ? "" : ` about ${step.about.type}`}: ${step.say}`);
  }
  if (messageId !== null) lines.push(`< ${(await h.rt.system("t").jobs.replyFor({ id: messageId }))?.text ?? "(no reply)"}`);
  for (const m of h.ports.messenger.sent.slice(before)) lines.push(`→ ${m.address}: ${m.text}${m.buttons.length === 0 ? "" : ` [${m.buttons.map((b) => b.label).join(" | ")}]`}`);
  return lines;
}

describe("GT-1: the house's replies, pinned", () => {
  for (const scene of SCENES) {
    test(`[GT-1] ${scene.name}`, async () => {
      const h = await testHousehold();
      try {
        h.ports.clock.set(at(MON, "05:30"), true);
        await waitForJob((await acceptTimer(h.rt, TimerKind.morningPlan, h.ports.clock.now())).jobId);
        const day = { date: MON };
        const lines: string[] = [];
        for (const step of scene.steps) lines.push(...(await run(h, day, step)));
        captured[scene.name] = lines;
        expect(lines).toEqual(UPDATE ? lines : golden[scene.name]);
      } finally {
        // DBOS runs one household's jobs at a time.
        await h.close();
      }
    });
  }
});
