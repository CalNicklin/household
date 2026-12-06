import { ActionKind, HandlerKind } from "@household/contracts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { contacts } from "../../practice/data.ts";
import { testHousehold, type TestHousehold } from "../testing/household.ts";
import { agentTools } from "../testing/tools.ts";
import { atLocal } from "../time.ts";

let h: TestHousehold;
const TZ = "Europe/London";
beforeAll(async () => {
  h = await testHousehold();
  h.ports.clock.set(atLocal("2026-11-03", 18, 0, TZ), true);
});
afterAll(async () => h.close());

const JESS = contacts.find((c) => c.name === "Jess")?.telegram ?? "";
const toJess = () => h.ports.messenger.sent.filter((m) => m.address === JESS);

describe("GT-23: a sitter is messaged only by a person's tap on the PRO-1 card", () => {
  test("[GT-23][PRO-1] a tap on the card's 'Ask Jess' sends Jess one message, signed by who tapped", async () => {
    const before = toJess().length;
    const a = await h.tap("sitter:2026-11-10", ActionKind.accept, { person: "priya", value: "Jess" });
    await h.wait(a);
    expect(toJess()).toHaveLength(before + 1);
    expect(toJess().at(-1)?.text).toBe("Hi Jess, are you free to babysit on Tuesday 10 November in the evening? — Priya (sent from our household app)");
  });

  test("[GT-23][PRV-8] no tool messages a sitter: booking one through the tools records it and sends nothing", async () => {
    const before = toJess().length;
    const { call, ref } = await agentTools(h.rt, "priya", { job: "job-gt23", message: "msg-gt23" });
    const jess = ref((i) => i.kind === HandlerKind.contact && i.line.startsWith("Jess"));
    const result = await call("schedule", { kind: HandlerKind.booking, who: [jess], when: { on: "2026-11-12" } });
    expect(result.error).toBeUndefined();
    expect((await h.rt.system("t").household.bookings()).some((b) => b.contact === "Jess" && b.date === "2026-11-12")).toBe(true);
    expect(toJess()).toHaveLength(before);
  });
});
