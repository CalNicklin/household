import { Channel, ExchangeState, JobStatus, ModelProvider, ViewKind } from "@household/contracts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type TestHousehold, testHousehold } from "../testing/household.ts";
import { atLocal, localDate } from "../time.ts";
import { conversationView } from "./conversation.ts";

let h: TestHousehold;

beforeAll(async () => {
  h = await testHousehold();
});
afterAll(async () => h.close());

const at = (date: string, hour: number) => h.ports.clock.set(atLocal(date, hour, 0, h.rt.timeZone).toISOString(), true);

type ToolCall = { tool: string; kind?: string; input: unknown; output: unknown };
/** Something said in the app and answered, as its job stored it: the message, the job's tool calls, and the house's reply. */
async function answered(text: string, reply: string, options: { person?: string; toolCalls?: ToolCall[] } = {}): Promise<string> {
  const api = h.rt.system("t");
  const person = options.person ?? "priya";
  const { messageId } = await api.jobs.acceptMessage({ household: h.env.HOUSEHOLD_ID, person, channel: Channel.app, text, attachments: [], dedupeKey: `test:${person}:${text}:${h.ports.clock.now().toISOString()}`, receivedAt: h.ports.clock.now().toISOString() });
  const id = `job-${messageId}`;
  await api.jobs.startJob({ id, messageId, provider: ModelProvider.practice, model: "practice" });
  await api.jobs.finishJob({ id, intent: "chat", status: JobStatus.succeeded, inputTokens: 0, outputTokens: 0, costMicros: 0, durationMs: 0, toolCalls: options.toolCalls ?? [], error: null });
  await api.jobs.addReply({ person, channel: Channel.app, text: reply, inReplyTo: messageId });
  return messageId;
}
const PICK = { ref: "washing:today", title: "Hang the washing out", why: "Dry until 2pm and you're both in all day" };
/** A look at the one thing, as the job keeps it: its data is the one thing it named. */
const lookedAtOneThing: ToolCall = { tool: "look", kind: ViewKind.oneThing, input: { view: ViewKind.oneThing }, output: { done: [], data: PICK, say: `${PICK.title}. ${PICK.why}` } };

describe("today's conversation with the house (HOU-159)", () => {
  test("[MOM-2][MOM-8][GT-19] (HOU-159) a question and its follow-up are both shown, oldest first, each with what you said and what the house said", async () => {
    const today = localDate(h.ports.clock.now(), h.rt.timeZone);
    at(today, 10);
    await answered("we're out of oat milk", "Added oat milk to the shop.");
    at(today, 9);
    await answered("what should I prioritise today?", `${PICK.title}. ${PICK.why}`, { toolCalls: [lookedAtOneThing] });
    const view = await conversationView(h.rt, "priya");
    expect(view.map((e) => e.said)).toEqual(["what should I prioritise today?", "we're out of oat milk"]);
    expect(view.map((e) => [e.state, e.reply?.text])).toEqual([
      [ExchangeState.answered, `${PICK.title}. ${PICK.why}`],
      [ExchangeState.answered, "Added oat milk to the shop."],
    ]);
    // The answer from a look at the one thing keeps the one thing it named; the follow-up is plain words.
    expect(view[0]?.reply?.pick).toEqual({ title: PICK.title, why: PICK.why });
    expect(view[1]?.reply?.pick).toBeNull();
  });

  test("[MOM-8] (HOU-159) one-tap buttons are taps, not things said, so they are not in the conversation", async () => {
    const before = (await conversationView(h.rt, "priya")).length;
    await h.wait(await h.tap("some-block", "not-today"));
    expect(await conversationView(h.rt, "priya")).toHaveLength(before);
  });

  test("[CH-3] (HOU-159) the conversation is person-scoped: Tom's messages and replies are not in Priya's", async () => {
    await answered("ring the plumber", "Added to the backlog: Ring the plumber.", { person: "tom" });
    const priya = await conversationView(h.rt, "priya");
    expect(priya.map((e) => e.said)).not.toContain("ring the plumber");
    expect((await conversationView(h.rt, "tom")).map((e) => e.said)).toEqual(["ring the plumber"]);
  });

  test("[MOM-2] (HOU-159) an exchange with no reply is waiting while its job runs, quiet when it finished with nothing to say, and failed when its job failed", async () => {
    const api = h.rt.system("t");
    const said = async (text: string) =>
      (
        await api.jobs.acceptMessage({
          household: h.env.HOUSEHOLD_ID,
          person: "priya",
          channel: Channel.app,
          text,
          attachments: [],
          dedupeKey: `test:${text}`,
          receivedAt: h.ports.clock.now().toISOString(),
        })
      ).messageId;
    const finish = (id: string, status: JobStatus) => api.jobs.finishJob({ id, intent: "chat", status, inputTokens: 0, outputTokens: 0, costMicros: 0, durationMs: 0, toolCalls: [], error: status === JobStatus.failed ? "boom" : null });
    const stateOf = async (text: string) => (await conversationView(h.rt, "priya")).find((e) => e.said === text);

    const noJob = await said("no job yet");
    expect(await stateOf("no job yet")).toMatchObject({ id: noJob, state: ExchangeState.waiting, reply: null });

    const running = await said("still running");
    await api.jobs.startJob({ id: `job-${running}`, messageId: running, provider: ModelProvider.practice, model: "practice" });
    expect((await stateOf("still running"))?.state).toBe(ExchangeState.waiting);

    const quiet = await said("nothing to say back");
    await api.jobs.startJob({ id: `job-${quiet}`, messageId: quiet, provider: ModelProvider.practice, model: "practice" });
    await finish(`job-${quiet}`, JobStatus.succeeded);
    expect(await stateOf("nothing to say back")).toMatchObject({ state: ExchangeState.quiet, reply: null });

    const failed = await said("this one breaks");
    await api.jobs.startJob({ id: `job-${failed}`, messageId: failed, provider: ModelProvider.practice, model: "practice" });
    await finish(`job-${failed}`, JobStatus.failed);
    expect(await stateOf("this one breaks")).toMatchObject({ state: ExchangeState.failed, reply: null });
  });

  test("[PRV-5] (HOU-159) only today's: tomorrow, yesterday's exchanges are gone", async () => {
    const today = localDate(h.ports.clock.now(), h.rt.timeZone);
    const [y, m, d] = today.split("-").map(Number);
    const tomorrow = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + 1)).toISOString().slice(0, 10);
    at(tomorrow, 7);
    expect(await conversationView(h.rt, "priya")).toEqual([]);
    await answered("what should I prioritise today?", `${PICK.title}. ${PICK.why}`, { toolCalls: [lookedAtOneThing] });
    expect((await conversationView(h.rt, "priya")).map((e) => e.said)).toEqual(["what should I prioritise today?"]);
  });

  test("[PRV-5] (HOU-159) with message retention off, what you said was never kept, so only the house's reply shows", async () => {
    // A tap made today, then retention turned off: redaction empties its attachments, and it is still a tap.
    await h.wait(await h.tap("another-block", "not-today"));
    const before = (await conversationView(h.rt, "priya")).length;
    await h.rt.as({ kind: "person", person: "priya" }).household.updateSettings({ retainMessages: false });
    await h.rt.system("t").jobs.redactAll();
    const view = await conversationView(h.rt, "priya");
    expect(view).toHaveLength(before);
    expect(view.length).toBeGreaterThan(0);
    expect(view.every((e) => e.said === null)).toBe(true);
    expect(view.every((e) => e.reply !== null)).toBe(true);
  });
});
