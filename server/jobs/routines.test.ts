import { ActorKind, Channel, RoutineCondition, RoutineStatus, zAppMessageOutput } from "@household/contracts";
import type { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { practicePhoto } from "../../practice/photo.ts";
import type { HttpEnv } from "../adapters/registry.ts";
import type { TestHousehold } from "../testing/household.ts";
import { householdWithApp, jobForKey, loginCookie, storedShape } from "../testing/http.ts";

let h: TestHousehold;
let app: Hono<HttpEnv>;

beforeAll(async () => {
  ({ h, app } = await householdWithApp());
});
afterAll(async () => h.close());

const replyTo = async (a: { messageId: string }) => (await h.rt.system("t").jobs.replyFor({ id: a.messageId }))?.text ?? "";
const said = async (text: string, person = "tom") => replyTo(await h.sayAndWait(text, { person }));
const SINCE = "2026-11-02T00:00:00.000Z";
/** This person's routines, newest ask last, as the backlog keeps them. */
const routinesOf = async (person: string) => (await h.rt.system("t").backlog.exportPerson({ person }))["routines"] ?? [];
const waiting = async (person: string) => h.rt.system("t").backlog.pendingRoutines({ owner: person, since: SINCE });

async function post(person: string, clientId: string, body: Record<string, unknown>): Promise<Response> {
  const cookie = await loginCookie(app, person);
  return app.request("/api/messages", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ clientId, ...body }) });
}

describe("RTN-1: say what you want to do regularly, hear what the house understood, change it or say yes, all in the chat", () => {
  test("[RTN-1] Cal's own words become a routine waiting for him, read back in the chat with a question", async () => {
    expect(await said("Schedule guitar practice, three times a week, about 30 minutes")).toBe("Here's what I understood: Guitar practice, 3 times a week, 30 min. Shall I save it, or is there anything to change?");
    const [guitar] = await waiting("tom");
    expect(guitar).toMatchObject({ owner: "tom", title: "Guitar practice", timesPerWeek: 3, minutes: 30, conditions: [], status: RoutineStatus.draft, createdVia: Channel.app });
  });

  test("[RTN-1] a change said in the chat changes that part only; then 'yes' saves it", async () => {
    expect(await said("make it four times a week")).toBe("Changed: Guitar practice, 4 times a week, 30 min. Shall I save it, or is there anything to change?");
    expect(await said("evenings only")).toBe("Changed: Guitar practice, 4 times a week, 30 min, evenings. Shall I save it, or is there anything to change?");
    // RTN-3: saved, this week's sessions are placed at once, and the reply says when.
    expect(await said("yes")).toBe("Saved as your routine: Guitar practice. Placed in your free time: today at 18:00, Wednesday at 18:00, Friday at 18:00 and Sunday at 17:00.");
    expect(await waiting("tom")).toEqual([]);
    expect((await routinesOf("tom")).map((r) => [r.title, r.timesPerWeek, r.minutes, r.conditions, r.status])).toEqual([["Guitar practice", 4, 30, [RoutineCondition.evenings], RoutineStatus.active]]);
    // With nothing waiting, "yes" saves nothing more.
    expect(await said("save them")).toBe("There's nothing waiting to be saved. Tell me what you'd like to do regularly and I'll schedule it.");
  });

  test("[RTN-1] several at once; a change to one names it, or the house asks which; nothing is a capture or a reminder", async () => {
    const before = (await h.rt.system("t").backlog.list()).length;
    expect(await said("I want to get out on my bike twice a week when it's dry, 2 hours and play guitar every day for 20 minutes")).toBe(
      "Here's what I understood: Bike, twice a week, 2 hours, dry weather; Play guitar, every day, 20 min. Shall I save them, or is there anything to change?",
    );
    expect(await said("make it 45 minutes")).toBe("Which one? Bike or Play guitar.");
    expect(await said("call it long ride")).toBe("Which one? Bike or Play guitar.");
    expect(await said("bike at weekends")).toBe("Changed: Bike, twice a week, 2 hours, dry weather and weekends. Shall I save them, or is there anything to change?");
    expect(await said("guitar 30 minutes")).toBe("Changed: Play guitar, every day, 30 min. Shall I save them, or is there anything to change?");
    expect(await said("looks good")).toBe(
      "Saved as your routines: Bike and Play guitar. Placed in your free time: Bike Saturday at 10:30; Play guitar today at 18:30, tomorrow at 18:00, Wednesday at 18:30, Thursday at 18:00, Friday at 18:30, Saturday at 10:00 and Sunday at 10:00. No room for Bike a second time this week, so it isn't on.",
    );
    expect((await h.rt.system("t").backlog.list()).length).toBe(before);
  });

  test("[RTN-1] 'no' turns them down: nothing is saved, and they can't be changed after", async () => {
    expect(await said("schedule yoga once a week", "priya")).toBe("Here's what I understood: Yoga, once a week, 30 min. Shall I save it, or is there anything to change?");
    expect(await said("no, forget it", "priya")).toBe("OK, I haven't saved it.");
    expect((await routinesOf("priya")).map((r) => r.status)).toEqual([RoutineStatus.discarded]);
    expect(await said("make it twice a week", "priya")).toBe("There's nothing waiting to be saved. Tell me what you'd like to do regularly and I'll schedule it.");
  });

  test("[RTN-1] a new ask replaces one left unanswered: only the latest is waiting, and the earlier one is never saved", async () => {
    await said("schedule swimming twice a week", "priya");
    expect(await said("schedule pilates once a week", "priya")).toBe("Here's what I understood: Pilates, once a week, 30 min. Shall I save it, or is there anything to change?");
    expect(await said("yes", "priya")).toBe("Saved as your routine: Pilates. Placed in your free time: Thursday at 18:00.");
    expect((await routinesOf("priya")).filter((r) => r.status === RoutineStatus.active).map((r) => r.title)).toEqual(["Pilates"]);
  });

  test("[RTN-1][PRV-1] a routine is its owner's: nobody else can change, save or turn it down; a system actor can't draft or save one, and a job only from the message it handles", async () => {
    await said("schedule a run 3 times a week");
    const [run] = await waiting("tom");
    if (run === undefined) throw new Error("no draft");
    // Priya saying yes saves nothing of Tom's.
    expect(await said("save them", "priya")).toBe("There's nothing waiting to be saved. Tell me what you'd like to do regularly and I'll schedule it.");
    const priya = h.rt.as({ kind: ActorKind.person, person: "priya" });
    await expect(priya.backlog.setRoutine({ id: run.id, minutes: 60, sourceMessage: "m" })).rejects.toThrow(/PRV-1/);
    await expect(priya.backlog.saveRoutines({ ids: [run.id], sourceMessage: "m" })).rejects.toThrow(/PRV-1/);
    await expect(priya.backlog.discardRoutines({ ids: [run.id], sourceMessage: "m" })).rejects.toThrow(/PRV-1/);
    const draft = { routines: [{ title: "x", timesPerWeek: 1, minutes: 30, conditions: [], days: [] }], createdVia: Channel.app, sourceMessage: "m" };
    await expect(h.rt.system("t").backlog.draftRoutines(draft)).rejects.toThrow(/needs a person/);
    await expect(h.rt.system("t").backlog.saveRoutines({ ids: [run.id], sourceMessage: "m" })).rejects.toThrow(/needs a person/);
    const job = h.rt.as({ kind: ActorKind.agent, job: "j", onBehalfOf: "tom", message: "another-message" });
    await expect(job.backlog.draftRoutines(draft)).rejects.toThrow(/PRV-1/);
    await expect(job.backlog.saveRoutines({ ids: [run.id], sourceMessage: "m" })).rejects.toThrow(/PRV-1/);
    expect((await waiting("tom")).map((r) => r.status)).toEqual([RoutineStatus.draft]);
    await said("no");
  });

  test("[RTN-1] 'yes, but evenings only' is a change, not a yes; a photo's words never answer for you", async () => {
    await said("schedule piano twice a week");
    expect(await said("yes, but evenings only")).toBe("Changed: Piano, twice a week, 30 min, evenings. Shall I save it, or is there anything to change?");
    const res = await post("tom", "photo-yes", { text: "", photo: { mediaType: "image/png", data: Buffer.from(practicePhoto("yes, save them")).toString("base64") } });
    expect(res.status).toBe(200);
    const { messageId } = await jobForKey(h.rt, "app:tom:photo-yes");
    expect(await replyTo({ messageId })).not.toMatch(/^Saved/);
    expect((await routinesOf("tom")).filter((r) => r.title === "Piano").map((r) => r.status)).not.toContain(RoutineStatus.active);
    await said("no");
  });

  test("[RTN-1] the message that asked for a routine can't also save, change or drop it: it is read back first", async () => {
    const job = h.rt.as({ kind: ActorKind.agent, job: "j", onBehalfOf: "tom", message: "same-turn" });
    const draft = { routines: [{ title: "Guitar", timesPerWeek: 3, minutes: 30, conditions: [], days: [] }], createdVia: Channel.app, sourceMessage: "same-turn" };
    const [guitar] = await job.backlog.draftRoutines(draft);
    if (guitar === undefined) throw new Error("no draft");
    await expect(job.backlog.saveRoutines({ ids: [guitar.id], sourceMessage: "same-turn" })).rejects.toThrow(/RTN-1/);
    await expect(job.backlog.setRoutine({ id: guitar.id, minutes: 60, sourceMessage: "same-turn" })).rejects.toThrow(/RTN-1/);
    await expect(job.backlog.discardRoutines({ ids: [guitar.id], sourceMessage: "same-turn" })).rejects.toThrow(/RTN-1/);
    expect((await waiting("tom")).map((r) => [r.title, r.status])).toEqual([["Guitar", RoutineStatus.draft]]);
    await said("no");
  });

  test("[RTN-1][RTN-2] a photo of a written list in the app's chat: each line is a routine, and the photo itself is kept nowhere", async () => {
    const photo = practicePhoto("Guitar - 3x a week, 30 min\nBike ride, weekends, 2 hours\nStretching every day 15 minutes");
    const res = await post("tom", "photo-1", { text: "schedule these in for me on a weekly basis", photo: { mediaType: "image/png", data: Buffer.from(photo).toString("base64") } });
    expect(res.status).toBe(200);
    const { messageId, job } = await jobForKey(h.rt, "app:tom:photo-1");
    expect(job.status).toBe("succeeded");
    expect(await replyTo({ messageId })).toBe(
      "Here's what I understood: Guitar, 3 times a week, 30 min; Bike ride, once a week, 2 hours, weekends; Stretching, every day, 15 min. Shall I save them, or is there anything to change?",
    );
    expect((await waiting("tom")).map((r) => r.title)).toEqual(["Guitar", "Bike ride", "Stretching"]);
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
    await said("no");
  });

  test("[RTN-1] 'remind me to practise guitar' is still a reminder, and a one-off job is still a capture", async () => {
    expect(await replyTo(await h.sayAndWait("remind me to practise guitar tonight", { person: "tom" }))).toMatch(/^I'll remind you at 20:00/);
    expect(await replyTo(await h.sayAndWait("fix the bike's brakes", { person: "tom" }))).toBe("Added to the backlog: Fix the bike's brakes.");
  });
});
