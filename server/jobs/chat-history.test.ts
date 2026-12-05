import { Agent } from "@mastra/core/agent";
import { Channel } from "@household/contracts";
import { z } from "zod";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { testHousehold, type TestHousehold } from "../testing/household.ts";

let h: TestHousehold;

beforeAll(async () => {
  h = await testHousehold();
});
afterAll(async () => h.close());
afterEach(() => vi.restoreAllMocks());

const replyTo = async (a: { messageId: string }) => (await h.rt.system("t").jobs.replyFor({ id: a.messageId }))?.text ?? "";

/** What the model was given for the last message the house answered with words. */
const zSent = z.array(z.object({ role: z.string(), content: z.unknown() }));
function lastSent(spy: { mock: { calls: unknown[][] } }): z.infer<typeof zSent> {
  const calls = spy.mock.calls.filter(([m]) => Array.isArray(m));
  return zSent.parse(calls.at(-1)?.[0] ?? []);
}

describe("MOM-10: the app's chat works like a normal chatbot", () => {
  test("[MOM-10] the model reads everything said in the app today, the house's questions included, before the new message", async () => {
    const first = await h.sayAndWait("what should I prioritise today?", { person: "tom" });
    const second = await h.sayAndWait("what's happening today?", { person: "tom" });
    const generate = vi.spyOn(Agent.prototype, "generate");
    await h.sayAndWait("thanks!", { person: "tom" });
    const sent = lastSent(generate);
    expect(sent.slice(0, -1)).toEqual([
      { role: "user", content: "what should I prioritise today?" },
      { role: "assistant", content: await replyTo(first) },
      { role: "user", content: "what's happening today?" },
      { role: "assistant", content: await replyTo(second) },
    ]);
    // The new message is last, with the house's own context lines.
    expect(sent.at(-1)).toMatchObject({ role: "user" });
    expect(String(sent.at(-1)?.content)).toMatch(/Message: thanks!$/);
  });

  test("[MOM-10] someone else's chat, and other channels, are never in it", async () => {
    await h.sayAndWait("what's on for the kids today?", { person: "priya" });
    await h.sayAndWait("we're out of bread", { person: "priya", channel: Channel.telegram });
    const generate = vi.spyOn(Agent.prototype, "generate");
    await h.sayAndWait("and tomorrow?", { person: "priya" });
    const said = lastSent(generate).map((m) => m.content);
    expect(said).toContain("what's on for the kids today?");
    expect(said.join(" ")).not.toMatch(/prioritise|out of bread/);
  });
});
