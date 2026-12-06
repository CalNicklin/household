import { ActionKind, type Block, BlockType, HandlerKind, ShoppingStatus, type SuggestionBlock } from "@household/contracts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { runLongStep } from "../agent/long-steps.ts";
import { NoShoppingHelper } from "../integrations/shopping-helper.ts";
import { planDay } from "../jobs/plan-day.ts";
import { eventually, testHousehold, type TestHousehold } from "../testing/household.ts";
import { agentTools } from "../testing/tools.ts";
import { localDate } from "../time.ts";
import { applyResponses } from "../views/screen.ts";
import { isShopNews, shoppingForPlan } from "./compose.ts";
import { gatherFacts, oneThingCandidates } from "./gather.ts";

const shopBlocks = (blocks: readonly Block[]) => blocks.filter((b) => "ref" in b && b.ref.startsWith("shopping:"));
const shopSuggestions = (blocks: readonly Block[]) => blocks.filter((b): b is SuggestionBlock => b.type === BlockType.suggestion && b.ref.startsWith("shopping:"));

let asks = 0;
/** Priya asks for something from the shop (as the model reads it into the add tool); its long step runs, then today is planned again. */
async function shop(h: TestHousehold, item: string): Promise<void> {
  const { scope, call } = await agentTools(h.rt, "priya", { message: `shop-blocks-${++asks}` });
  await call("add", { kind: HandlerKind.shop, items: [{ text: item }] });
  for (const e of scope.effects) if (e.type === "long") await runLongStep(h.rt, e.step, "priya");
  await planDay(localDate(h.ports.clock.now(), h.rt.timeZone), "test", null);
}

describe("HOU-157: with no shopping helper connected, a shop request makes no home block", () => {
  let h: TestHousehold;
  beforeAll(async () => {
    h = await testHousehold({ ports: { shopping: new NoShoppingHelper() } });
  });
  afterAll(async () => h.close());

  test("[HOME-4][AUT-1] a new request is saved, an older one that says failed is too, and neither makes a block on today's plan", async () => {
    const date = localDate(h.ports.clock.now(), h.rt.timeZone);
    await shop(h, "saffron");
    const api = h.rt.system("t");
    await eventually(async () => (await api.shopping.recent()).some((r) => r.item === "saffron" && r.status === ShoppingStatus.saved));
    // A request from before HOU-148, when the missing helper made it "failed" (Cal's printer rows).
    const tap = h.rt.as({ kind: "agent", job: "job-legacy", onBehalfOf: "priya", message: "msg-legacy" });
    const legacy = await tap.shopping.request({ item: "the canon printer working", sourceMessage: "msg-legacy:printer" });
    await api.shopping.update({ id: legacy.id, status: ShoppingStatus.failed, chosen: null, options: [] });
    await planDay(date, "test", null);
    const plan = await api.plans.latest({ date });
    expect(plan).not.toBeNull();
    expect(shopBlocks(plan?.blocks ?? [])).toEqual([]);
    expect(JSON.stringify(plan?.blocks)).not.toMatch(/Couldn't find|saffron|canon printer/);
  });
});

describe("HOU-157: a shop block that does show (a helper is connected) has a one-tap dismiss", () => {
  let h: TestHousehold;
  beforeAll(async () => {
    h = await testHousehold();
  });
  afterAll(async () => h.close());

  test("[HOME-4][PRO-9] 'Couldn't find' and 'Added to the shop' each carry Dismiss; tapping it closes the block and dismisses the request", async () => {
    const date = localDate(h.ports.clock.now(), h.rt.timeZone);
    const api = h.rt.system("t");
    await shop(h, "dragonfruit");
    await shop(h, "bananas");
    const blocks = async () => shopSuggestions((await api.plans.latest({ date }))?.blocks ?? []);
    await eventually(async () => (await blocks()).length === 2);
    const failed = (await blocks()).find((b) => b.title === "Couldn't find dragonfruit");
    const added = (await blocks()).find((b) => b.title.startsWith("Added to the shop: Bananas"));
    for (const b of [failed, added]) expect(b?.actions).toEqual([{ kind: ActionKind.notToday, label: "Dismiss", ref: b?.ref }]);
    const ref = failed?.ref ?? "";
    await h.wait(await h.tap(ref, ActionKind.notToday));
    expect((await api.shopping.get({ id: ref.slice("shopping:".length) }))?.status).toBe(ShoppingStatus.dismissed);
    expect((await api.plans.responsesOn({ date })).some((r) => r.ref === ref && r.action === ActionKind.notToday)).toBe(true);
    await eventually(async () => !(await blocks()).some((b) => b.ref === ref));
  });

  test("[MOM-2][HOME-4] a shop card is never the one thing to do now, and dismissing 'Added to the shop' closes it with nothing learned or remembered", async () => {
    const date = localDate(h.ports.clock.now(), h.rt.timeZone);
    const api = h.rt.system("t");
    const added = async () => shopSuggestions((await api.plans.latest({ date }))?.blocks ?? []).find((b) => b.title.startsWith("Added to the shop: Bananas"));
    await eventually(async () => (await added()) !== undefined);
    const facts = await gatherFacts(h.rt, date, 2);
    const candidates = await oneThingCandidates(h.rt, facts, date, h.ports.clock.now(), new Set(), "priya");
    expect(candidates.filter((c) => c.ref.startsWith("shopping:"))).toEqual([]);
    const ref = (await added())?.ref ?? "";
    const events = (await api.learning.events()).length;
    const accepted = await h.tap(ref, ActionKind.notToday);
    await h.wait(accepted);
    expect((await api.learning.events()).length).toBe(events);
    expect((await api.jobs.replies({ person: "priya" })).some((r) => r.text === "Okay, dismissed.")).toBe(true);
    // The screen shows the plan through today's responses: the dismissed card is gone from it.
    const closed = new Set((await api.plans.responsesOn({ date })).filter((r) => r.action === ActionKind.notToday).map((r) => r.ref));
    const shown = applyResponses((await api.plans.latest({ date }))?.blocks ?? [], closed);
    expect(shown.some((b) => "ref" in b && b.ref === ref)).toBe(false);
  });

  test("[AUT-3][MOM-2] the 'Which one?' question is a real suggestion, not shop news, so it can still be the one thing", async () => {
    const date = localDate(h.ports.clock.now(), h.rt.timeZone);
    const api = h.rt.system("t");
    await shop(h, "oatly");
    const question = async () => shopSuggestions((await api.plans.latest({ date }))?.blocks ?? []).find((b) => b.title === "Which oatly?");
    await eventually(async () => (await question()) !== undefined);
    const q = await question();
    expect(q === undefined ? true : isShopNews(q)).toBe(false);
    const candidates = await oneThingCandidates(h.rt, await gatherFacts(h.rt, date, 2), date, h.ports.clock.now(), new Set(), "priya");
    expect(candidates.map((c) => c.ref)).toContain(q?.ref);
  });

  test("[HOME-4] shoppingForPlan keeps every request with a helper and none without", () => {
    const r = { id: "r", item: "x", person: "priya", status: ShoppingStatus.failed, chosen: null, options: [], runId: null, createdAt: "2026-11-02T07:00:00.000Z" };
    expect(shoppingForPlan([r], true)).toEqual([r]);
    expect(shoppingForPlan([r], false)).toEqual([]);
  });
});
