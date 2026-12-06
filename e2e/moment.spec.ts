import { Limits } from "@household/contracts";
import { dayStatus, evidence, expect, login, reset, test, waitForJob } from "./fixtures.ts";

test.beforeEach(async ({ request }) => reset(request));

test("[MOM-8] talking works the same as typing", async ({ page }) => {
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
  await waitForJob(request, await dayStatus(request, "priya", "slow"));
  await expect(page.getByText("If you do one thing")).toBeVisible();
  await expect(page.getByText(/Slow day · Priya said so at/)).toBeVisible();
  const still = page.getByRole("list", { name: "Still happening" });
  await expect(still.getByText(/Bins out/)).toBeVisible();
  await expect(still.getByText(/Nursery/).first()).toBeVisible();
  // MOM-5: only the app's own suggestions are hidden.
  await expect(page.getByText("Hang the washing out")).toHaveCount(0);
  await evidence(page, "MOM-1-slow-day");
});

test("[MOM-3] a slow day Tom sets on his phone is the whole house's, and shows on the iPad within two seconds", async ({ page, request }) => {
  await login(page);
  await expect(page.getByText("Hang the washing out")).toBeVisible();
  const t0 = Date.now();
  await dayStatus(request, "tom", "slow");
  // limit: liveUpdateBudgetMs
  await expect(page.getByText("If you do one thing")).toBeVisible({ timeout: Limits.liveUpdateBudgetMs.value });
  expect(Date.now() - t0).toBeLessThan(Limits.liveUpdateBudgetMs.value);
  await expect(page.getByText(/Slow day · Tom said so/)).toBeVisible();
  await evidence(page, "MOM-3-slow-day-from-phone");
});
