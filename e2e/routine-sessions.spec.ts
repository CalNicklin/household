import { evidence, expect, login, reset, script, test } from "./fixtures.ts";

/**
 * RTN-3: a routine saved in the chat gets this week's sessions at once, in its owner's free time; the
 * reply says when, and they show on Week on their days.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test("[RTN-3] say yes to a routine and its sessions this week are placed in your free time: the reply says when, and Week shows them", async ({ page, request }) => {
  await reset(request);
  await login(page, "tom");
  const box = page.getByRole("textbox", { name: /tell the house|ask the house/i });
  const say = async (text: string) => {
    await box.fill(text);
    await page.getByRole("button", { name: "Send" }).click();
  };
  // GT-25: what the model reads is fixed: the routine as typed fields, then yes to it (In view 5, the routine waiting).
  await script(request, "Schedule bike rides three times a week, about an hour", { tool: "schedule", input: { kind: "routine", what: "Bike rides", count: { times: 3, per: "week" }, minutes: 60, attrs: { conditions: [] }, when: {} } });
  await script(request, "yes", { tool: "confirm", input: { refs: [5], answer: "save" } });
  await say("Schedule bike rides three times a week, about an hour");
  await expect(page.getByText("Here's what I understood: Bike rides, 3 times a week, 1 hour. Shall I save it, or is there anything to change?")).toBeVisible();
  await say("yes");
  const reply = page.getByText(/^Saved as your routine: Bike rides\. Placed in your free time: .+ at \d\d:\d\d, .+ at \d\d:\d\d and .+ at \d\d:\d\d\.$/);
  await expect(reply).toBeVisible();
  await evidence(page, "RTN-3-chat", { fullPage: false });

  await page.goto("/week");
  const sessions = page.getByRole("button", { name: "Bike rides · Tom's routine · 60 min" });
  await expect(sessions).toHaveCount(3);
  await sessions.first().scrollIntoViewIfNeeded();
  await evidence(page, "RTN-3-week", { fullPage: true });
});
