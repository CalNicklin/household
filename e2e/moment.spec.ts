import { Limits } from "@household/contracts";
import { evidence, expect, login, reset, say, script, telegram, test, timer } from "./fixtures.ts";

test.beforeEach(async ({ request }) => reset(request));

test("[MOM-8] talking works the same as typing", async ({ page, request }) => {
  await script(request, "we're out of bananas", { tool: "add", input: { kind: "shop", items: [{ text: "bananas" }] } });
  await page.addInitScript(() => {
    class FakeRecognition extends EventTarget {
      lang = "en-GB";
      interimResults = false;
      continuous = false;
      start() {
        setTimeout(() => {
          this.dispatchEvent(Object.assign(new Event("result"), { results: [[{ transcript: "we're out of bananas" }]], resultIndex: 0 }));
          this.dispatchEvent(new Event("end"));
        }, 50);
      }
      stop() {}
      abort() {}
    }
    Object.assign(window, { SpeechRecognition: FakeRecognition, webkitSpeechRecognition: FakeRecognition });
  });
  await login(page);
  await page.getByRole("button", { name: "Talk" }).click();
  // What was heard is sent as if typed: it shows in today's conversation as what you said.
  await expect(page.getByRole("region", { name: "Today with the house" }).getByText("“we're out of bananas”")).toBeVisible();
  await evidence(page, "MOM-8-talking");
});

test("[HOME-8][MOM-1][MOM-5] a slow day rearranges the screen with no code changed: one thing, and the fixed things still happening", async ({ page, request }) => {
  await login(page);
  await expect(page.getByText("Hang the washing out")).toBeVisible();
  // GT-25: "slow day" is read as today's slow day, fixed, so this journey tests the screen and the rule.
  await script(request, "slow day", { tool: "schedule", input: { kind: "day-status", when: {}, attrs: { status: "slow" } } });
  await say(page, "slow day");
  await expect(page.getByText("If you do one thing")).toBeVisible();
  await expect(page.getByText(/Slow day · Priya said so at/)).toBeVisible();
  const still = page.getByRole("list", { name: "Still happening" });
  await expect(still.getByText(/Bins out/)).toBeVisible();
  await expect(still.getByText(/Nursery/).first()).toBeVisible();
  // MOM-5: only the app's own suggestions are hidden.
  await expect(page.getByText("Hang the washing out")).toHaveCount(0);
  await evidence(page, "MOM-1-slow-day");
});

test("[MOM-3] a slow day Tom sets on his phone (Telegram) is the whole house's, and shows on the iPad within two seconds", async ({ page, request }) => {
  await login(page);
  await expect(page.getByText("Hang the washing out")).toBeVisible();
  await script(request, "slow day", { tool: "schedule", input: { kind: "day-status", when: {}, attrs: { status: "slow" } } });
  const t0 = Date.now();
  await telegram(request, { update_id: 8001, message: { chat: { id: 1002 }, from: { id: 1002 }, text: "slow day" } });
  // limit: liveUpdateBudgetMs
  await expect(page.getByText("If you do one thing")).toBeVisible({ timeout: Limits.liveUpdateBudgetMs.value });
  expect(Date.now() - t0).toBeLessThan(Limits.liveUpdateBudgetMs.value);
  await expect(page.getByText(/Slow day · Tom said so/)).toBeVisible();
  await evidence(page, "MOM-3-slow-day-from-phone");
});

test("[MOM-4] a slow day ends at midnight unless you extend it; the next morning is normal", async ({ page, request }) => {
  await script(request, "slow day", { tool: "schedule", input: { kind: "day-status", when: {}, attrs: { status: "slow" } } });
  await login(page);
  await say(page, "slow day");
  await expect(page.getByText("If you do one thing")).toBeVisible();
  await timer(request, "morning-plan", "2026-11-03T05:30:00.000Z");
  await request.post("/api/practice/clock", { data: { at: "2026-11-03T07:00:00.000Z" } });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Tuesday 3 November" })).toBeVisible();
  await expect(page.getByText("If you do one thing")).toHaveCount(0);
  await evidence(page, "MOM-4-next-morning-normal");
});
