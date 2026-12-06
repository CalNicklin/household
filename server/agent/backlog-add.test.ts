import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { testHousehold, type TestHousehold } from "../testing/household.ts";
import { agentTools } from "../testing/tools.ts";
import { atLocal } from "../time.ts";

let h: TestHousehold;
const TZ = "Europe/London";
beforeAll(async () => {
  h = await testHousehold({ jobs: false });
  h.ports.clock.set(atLocal("2026-11-02", 9, 0, TZ), true);
});
afterAll(async () => h.close());

const listed = async () => (await h.rt.system("t").backlog.list()).map((i) => i.text);

describe("GT-9: a backlog item's tags and deadline come typed from the model; code never reads its words", () => {
  test("[CAP-3][GT-9][GT-11] an item without tags is refused with what to send, and nothing is added", async () => {
    const { call } = await agentTools(h.rt, "priya", { job: "job-untagged", message: "msg-untagged" });
    const result = await call("add", { kind: "backlog", items: [{ text: "Ring the plumber by Friday" }] });
    expect(result).toMatchObject({ error: expect.stringContaining("Give each item attrs.tags") });
    expect(await listed()).not.toContain("Ring the plumber by Friday");
  });

  test("[CAP-2][HOU-178] the deadline the model read is stored as one instant and said back; words alone set none", async () => {
    const { call } = await agentTools(h.rt, "priya", { job: "job-fridge", message: "msg-fridge" });
    const result = await call("add", { kind: "backlog", items: [{ text: "Clean the garage fridge ready for collection by Friday lunchtime", attrs: { tags: ["short"], neededBy: { on: "fri", part: "midday" } } }] });
    expect(result.say).toBe("Added to the backlog: Clean the garage fridge ready for collection by Friday lunchtime. It's needed by 12:00 Friday 6 November, so I'll only suggest it before then.");
    const items = await h.rt.system("t").backlog.list();
    expect(items.find((i) => i.text.startsWith("Clean the garage fridge"))?.neededBy).toBe(atLocal("2026-11-06", 12, 0, TZ).toISOString());
    // The same words with no neededBy from the model: the house reads nothing from them.
    const { call: again } = await agentTools(h.rt, "priya", { job: "job-words", message: "msg-words" });
    await again("add", { kind: "backlog", items: [{ text: "Return the library books by Friday", attrs: { tags: ["trip-out"] } }] });
    expect((await h.rt.system("t").backlog.list()).find((i) => i.text === "Return the library books by Friday")?.neededBy).toBeNull();
  });

  test("[CAP-2][GT-3] a deadline already gone is left out and said, and the item is still added", async () => {
    const { call } = await agentTools(h.rt, "priya", { job: "job-gone", message: "msg-gone" });
    const result = await call("add", { kind: "backlog", items: [{ text: "Post the form by Sunday", attrs: { tags: ["quick"], neededBy: { on: "2026-11-01" } } }] });
    expect(result.say).toBe("Added to the backlog: Post the form by Sunday. I've left out when it's needed by: Sunday 1 November has already gone.");
    expect(await listed()).toContain("Post the form by Sunday");
  });
});
