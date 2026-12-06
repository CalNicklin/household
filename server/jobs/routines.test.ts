import { ActorKind, Channel, ConfirmAnswer, HandlerKind, RoutineCondition, RoutineStatus, zAppMessageOutput } from "@household/contracts";
import type { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { practicePhoto } from "../../practice/photo.ts";
import type { HttpEnv } from "../adapters/registry.ts";
import type { TestHousehold } from "../testing/household.ts";
import { householdWithApp, jobForKey, loginCookie, storedShape } from "../testing/http.ts";
import { agentTools } from "../testing/tools.ts";

let h: TestHousehold;
let app: Hono<HttpEnv>;

beforeAll(async () => {
  ({ h, app } = await householdWithApp());
});
afterAll(async () => h.close());

const replyTo = async (a: { messageId: string }) => (await h.rt.system("t").jobs.replyFor({ id: a.messageId }))?.text ?? "";
const SINCE = "2026-11-02T00:00:00.000Z";
/** This person's routines, newest ask last, as the backlog keeps them. */
const routinesOf = async (person: string) => (await h.rt.system("t").backlog.exportPerson({ person }))["routines"] ?? [];
const waiting = async (person: string) => h.rt.system("t").backlog.pendingRoutines({ owner: person, since: SINCE });

let messages = 0;
/** One message's job: the tools as the model calls them, with that message's In view list. */
const turn = async (person = "tom", options: { withPhoto?: boolean } = {}) => agentTools(h.rt, person, { message: `rtn-${++messages}`, ...options });
/** The In view numbers of the routines waiting to save, as this message's job sees them. */
const waitingRefs = (t: Awaited<ReturnType<typeof turn>>) => t.scope.inView.filter((i) => i.kind === HandlerKind.routine).map((i) => i.n);
/** A routine asked for, as the model reads it into the schedule tool. */
const routine = (what: string, parts: { times?: number; minutes?: number; conditions?: RoutineCondition[] } = {}) => ({
  kind: HandlerKind.routine,
  what,
  when: {},
  ...(parts.times === undefined ? {} : { count: { times: parts.times, per: "week" } }),
  ...(parts.minutes === undefined ? {} : { minutes: parts.minutes }),
  ...(parts.conditions === undefined ? {} : { attrs: { conditions: parts.conditions } }),
});
/** The person answers what is waiting: every routine waiting, saved or dropped. */
async function answer(person: string, reply: ConfirmAnswer): Promise<string> {
  const t = await turn(person);
  return (await t.call("confirm", { refs: waitingRefs(t), answer: reply })).say;
}
/** A later message of Tom's changes one waiting routine, named by its title: what the house says back. */
async function change(title: string, parts: Record<string, unknown>): Promise<string> {
  const t = await turn();
  return (await t.call("change", { changes: [{ ref: t.ref((i) => i.kind === HandlerKind.routine && i.line.startsWith(`${title}:`)), ...parts }] })).say;
}

async function post(person: string, clientId: string, body: Record<string, unknown>): Promise<Response> {
  const cookie = await loginCookie(app, person);
  return app.request("/api/messages", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ clientId, ...body }) });
}

describe("RTN-1: say what you want to do regularly, hear what the house understood, change it or say yes, all in the chat", () => {
  test("[RTN-1][GT-17] a routine asked for becomes a draft waiting for its owner, read back in the chat with a question", async () => {
    const { call } = await turn();
    expect((await call("schedule", routine("Guitar practice", { times: 3, minutes: 30 }))).say).toBe("Here's what I understood: Guitar practice, 3 times a week, 30 min. Shall I save it, or is there anything to change?");
    const [guitar] = await waiting("tom");
    expect(guitar).toMatchObject({ owner: "tom", title: "Guitar practice", timesPerWeek: 3, minutes: 30, conditions: [], status: RoutineStatus.draft, createdVia: Channel.app });
  });

  test("[RTN-1][GT-17] a change changes that part only; then a yes saves it", async () => {
    expect(await change("Guitar practice", { count: { times: 4, per: "week" } })).toBe("Changed: Guitar practice, 4 times a week, 30 min. Shall I save it, or is there anything to change?");
    expect(await change("Guitar practice", { attrs: { conditions: [RoutineCondition.evenings] } })).toBe("Changed: Guitar practice, 4 times a week, 30 min, evenings. Shall I save it, or is there anything to change?");
    // RTN-3: saved, this week's sessions are placed at once, and the reply says when.
    expect(await answer("tom", ConfirmAnswer.save)).toBe("Saved as your routine: Guitar practice. Placed in your free time: today at 18:00, Wednesday at 18:00, Friday at 18:00 and Sunday at 17:00. They're also on your Week and calendar for the next four weeks, and keep going after that.");
    expect(await waiting("tom")).toEqual([]);
    expect((await routinesOf("tom")).map((r) => [r.title, r.timesPerWeek, r.minutes, r.conditions, r.status])).toEqual([["Guitar practice", 4, 30, [RoutineCondition.evenings], RoutineStatus.active]]);
  });

  test("[RTN-1] several at once; a change to one names it; nothing is a capture or a reminder", async () => {
    const before = (await h.rt.system("t").backlog.list()).length;
    const asked = await turn();
    await asked.call("schedule", routine("Bike", { times: 2, minutes: 120, conditions: [RoutineCondition.dry] }));
    expect((await asked.call("schedule", routine("Play guitar", { times: 7, minutes: 20 }))).say).toBe("Here's what I understood: Play guitar, every day, 20 min. Shall I save it, or is there anything to change?");
    expect((await waiting("tom")).map((r) => [r.title, r.timesPerWeek, r.minutes])).toEqual([
      ["Bike", 2, 120],
      ["Play guitar", 7, 20],
    ]);
    expect(await change("Bike", { attrs: { conditions: [RoutineCondition.dry, RoutineCondition.weekends] } })).toBe("Changed: Bike, twice a week, 2 hours, dry weather and weekends. Shall I save them, or is there anything to change?");
    expect(await change("Play guitar", { minutes: 30 })).toBe("Changed: Play guitar, every day, 30 min. Shall I save them, or is there anything to change?");
    expect(await answer("tom", ConfirmAnswer.save)).toBe(
      "Saved as your routines: Bike and Play guitar. Placed in your free time: Bike Saturday at 10:30; Play guitar today at 18:30, tomorrow at 18:00, Wednesday at 18:30, Thursday at 18:00, Friday at 18:30, Saturday at 10:00 and Sunday at 10:00. No room for Bike a second time this week, so it isn't on. Play guitar is also on your Week and calendar for the next four weeks, and keeps going after that. Bike needs dry weather, so each week of it is placed that Monday morning, once the forecast reaches it.",
    );
    expect((await h.rt.system("t").backlog.list()).length).toBe(before);
    // RTN-3: the routine that needs dry weather waits for each week's forecast; the other is on for the four weeks.
    const later = await h.rt.system("t").backlog.routineSessions({ from: "2026-11-09", to: "2026-11-23" });
    expect([...new Set(later.map((s) => s.title))].filter((t) => t === "Bike" || t === "Play guitar")).toEqual(["Play guitar"]);
  });

  test("[RTN-1][GT-17] 'no' turns them down: nothing is saved, and nothing is left to change", async () => {
    const { call } = await turn("priya");
    // Nothing said about how often or how long: the house assumes once a week and 30 minutes.
    expect((await call("schedule", routine("Yoga"))).say).toBe("Here's what I understood: Yoga, once a week, 30 min. Shall I save it, or is there anything to change?");
    expect(await answer("priya", ConfirmAnswer.drop)).toBe("OK, I haven't saved it.");
    expect((await routinesOf("priya")).map((r) => r.status)).toEqual([RoutineStatus.discarded]);
    expect(await waiting("priya")).toEqual([]);
  });

  test("[RTN-1] a new ask replaces one left unanswered: only the latest is waiting, and the earlier one is never saved", async () => {
    await (await turn("priya")).call("schedule", routine("Swimming", { times: 2 }));
    expect((await (await turn("priya")).call("schedule", routine("Pilates", { times: 1 }))).say).toBe("Here's what I understood: Pilates, once a week, 30 min. Shall I save it, or is there anything to change?");
    expect(await answer("priya", ConfirmAnswer.save)).toBe("Saved as your routine: Pilates. Placed in your free time: Thursday at 18:00. They're also on your Week and calendar for the next four weeks, and keep going after that.");
    expect((await routinesOf("priya")).filter((r) => r.status === RoutineStatus.active).map((r) => r.title)).toEqual(["Pilates"]);
  });

  test("[RTN-1][PRV-1] a routine is its owner's: nobody else can change, save or turn it down; a system actor can't draft or save one, and a job only from the message it handles", async () => {
    await (await turn()).call("schedule", routine("Run", { times: 3 }));
    const [run] = await waiting("tom");
    if (run === undefined) throw new Error("no draft");
    // Tom's routine isn't In view for Priya's messages, so nothing she says can save it.
    expect(waitingRefs(await turn("priya"))).toEqual([]);
    const priya = h.rt.as({ kind: ActorKind.person, person: "priya" });
    await expect(priya.backlog.setRoutine({ id: run.id, minutes: 60, sourceMessage: "m" })).rejects.toThrow(/PRV-1/);
    await expect(priya.backlog.saveRoutines({ ids: [run.id], sourceMessage: "m" })).rejects.toThrow(/PRV-1/);
    await expect(priya.backlog.discardRoutines({ ids: [run.id], sourceMessage: "m" })).rejects.toThrow(/PRV-1/);
    const draft = { routine: { title: "x", timesPerWeek: 1, minutes: 30, conditions: [], days: [] }, createdVia: Channel.app, sourceMessage: "m", index: 0 };
    await expect(h.rt.system("t").backlog.draftRoutine(draft)).rejects.toThrow(/needs a person/);
    await expect(h.rt.system("t").backlog.saveRoutines({ ids: [run.id], sourceMessage: "m" })).rejects.toThrow(/needs a person/);
    const job = h.rt.as({ kind: ActorKind.agent, job: "j", onBehalfOf: "tom", message: "another-message" });
    await expect(job.backlog.draftRoutine(draft)).rejects.toThrow(/PRV-1/);
    await expect(job.backlog.saveRoutines({ ids: [run.id], sourceMessage: "m" })).rejects.toThrow(/PRV-1/);
    expect((await waiting("tom")).map((r) => r.status)).toEqual([RoutineStatus.draft]);
    await answer("tom", ConfirmAnswer.drop);
  });

  test("[RTN-1] a photo's words never answer for you: with a photo, waiting routines can't be saved, changed or dropped", async () => {
    await (await turn()).call("schedule", routine("Piano", { times: 2 }));
    const withPhoto = await turn("tom", { withPhoto: true });
    const [ref] = waitingRefs(withPhoto);
    for (const reply of [ConfirmAnswer.save, ConfirmAnswer.drop]) expect(await withPhoto.call("confirm", { refs: [ref], answer: reply })).toMatchObject({ done: [], say: "I've read the photo, but it can't answer for you: reply in the chat to save, change or drop what's waiting." });
    expect(await withPhoto.call("change", { changes: [{ ref, minutes: 45 }] })).toMatchObject({ done: [] });
    expect((await waiting("tom")).map((r) => [r.title, r.minutes, r.status])).toEqual([["Piano", 30, RoutineStatus.draft]]);
    await answer("tom", ConfirmAnswer.drop);
  });

  test("[RTN-1] the message that asked for a routine can't also save, change or drop it: it is read back first", async () => {
    const job = h.rt.as({ kind: ActorKind.agent, job: "j", onBehalfOf: "tom", message: "same-turn" });
    const guitar = await job.backlog.draftRoutine({ routine: { title: "Guitar", timesPerWeek: 3, minutes: 30, conditions: [], days: [] }, createdVia: Channel.app, sourceMessage: "same-turn", index: 0 });
    await expect(job.backlog.saveRoutines({ ids: [guitar.id], sourceMessage: "same-turn" })).rejects.toThrow(/RTN-1/);
    await expect(job.backlog.setRoutine({ id: guitar.id, minutes: 60, sourceMessage: "same-turn" })).rejects.toThrow(/RTN-1/);
    await expect(job.backlog.discardRoutines({ ids: [guitar.id], sourceMessage: "same-turn" })).rejects.toThrow(/RTN-1/);
    expect((await waiting("tom")).map((r) => [r.title, r.status])).toEqual([["Guitar", RoutineStatus.draft]]);
    await answer("tom", ConfirmAnswer.drop);
  });

  test("[RTN-1][RTN-2] a photo of a written list in the app's chat is read in its job, and the photo itself is kept nowhere", async () => {
    const photo = practicePhoto("Guitar - 3x a week, 30 min\nBike ride, weekends, 2 hours\nStretching every day 15 minutes");
    const res = await post("tom", "photo-1", { text: "schedule these in for me on a weekly basis", photo: { mediaType: "image/png", data: Buffer.from(photo).toString("base64") } });
    expect(res.status).toBe(200);
    const { messageId, job } = await jobForKey(h.rt, "app:tom:photo-1");
    expect(job.status).toBe("succeeded");
    // The message says a photo came; its bytes are in no message, job record or object store, and not held after the job.
    expect((await storedShape(h.rt, messageId)).attachments).toEqual([{ kind: "image", mediaType: "image/png" }]);
    expect(h.rt.photos.get("app:tom:photo-1")).toBeNull();
    // A slice from the middle, past the header every PNG shares, so it is this photo's own bytes.
    const b64 = Buffer.from(photo).toString("base64");
    const own = b64.slice(Math.floor(b64.length / 2) - 30, Math.floor(b64.length / 2) + 30);
    expect(JSON.stringify(job)).not.toContain(own);
    expect(JSON.stringify(await h.rt.system("t").jobs.message({ id: messageId }))).not.toContain(own);
    expect([...h.ports.objects.objects.values()].some((o) => Buffer.from(o.body).equals(Buffer.from(photo)))).toBe(false);
  });

  test("[RTN-2] a photo whose bytes are gone before its job reads them (a restart) is asked for again, not guessed", async () => {
    const photo = practicePhoto("Swim twice a week");
    h.rt.photos.drop("app:tom:photo-2");
    const original = h.rt.photos.hold.bind(h.rt.photos);
    h.rt.photos.hold = () => {};
    try {
      await post("tom", "photo-2", { text: "", photo: { mediaType: "image/png", data: Buffer.from(photo).toString("base64") } });
    } finally {
      h.rt.photos.hold = original;
    }
    const { messageId, job } = await jobForKey(h.rt, "app:tom:photo-2");
    expect(job.status).toBe("succeeded");
    expect(await replyTo({ messageId })).toBe("I couldn't read that photo. Please send it again.");
  });

  test("[RTN-1] a photo bigger than a model can read is refused before it is read", async () => {
    const res = await post("tom", "photo-3", { text: "", photo: { mediaType: "image/png", data: "A".repeat(7_500_000) } });
    expect(res.status).toBe(413);
  });

  test("[RTN-1] bytes that aren't the photo they say they are are refused, and nothing is held", async () => {
    const res = await post("tom", "photo-4", { text: "", photo: { mediaType: "image/jpeg", data: Buffer.from(practicePhoto("Swim")).toString("base64") } });
    expect(res.status).toBe(415);
    expect(h.rt.photos.get("app:tom:photo-4")).toBeNull();
  });

  test("[RTN-2] a photo sent again after its job ran is not held again", async () => {
    const photo = { mediaType: "image/png", data: Buffer.from(practicePhoto("Swim twice a week")).toString("base64") };
    await post("tom", "photo-5", { text: "schedule this", photo });
    expect((await jobForKey(h.rt, "app:tom:photo-5")).job.status).toBe("succeeded");
    const again = await post("tom", "photo-5", { text: "schedule this", photo });
    expect(zAppMessageOutput.parse(await again.json()).duplicate).toBe(true);
    expect(h.rt.photos.get("app:tom:photo-5")).toBeNull();
  });
});
