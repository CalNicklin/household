import { evidence, expect, login, reset, test } from "./fixtures.ts";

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
