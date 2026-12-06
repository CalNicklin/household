import { z } from "zod";
import { evidence, expect, json, login, reset, script, test } from "./fixtures.ts";

/**
 * RTN-4: a routine's sessions, once placed, are on their owner's own Google calendar as events the app
 * made (the practice calendar stands in for Google), and on Week like any other event.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const TOMS = "tom@practice.home";
const zMade = z.object({ madeByHouse: z.array(z.object({ title: z.string(), start: z.string(), end: z.string(), madeByHouse: z.literal(true), description: z.string(), session: z.string() })) });

test("[RTN-4] say yes to a routine and its sessions for the next four weeks go on your own calendar as events the app made, and show on Week", async ({ page, request }) => {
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
  await expect(page.getByText(/^Saved as your routine: Bike rides\. Placed in your free time: /)).toBeVisible();

  // On Tom's own calendar, each marked as made by the app; on no one else's.
  const made = async (calendar: string) => (await json(zMade, await page.request.get(`/api/practice/calendar?calendar=${encodeURIComponent(calendar)}`))).madeByHouse;
  // Three a week, for the four weeks from Monday 2 November.
  await expect.poll(async () => (await made(TOMS)).length).toBe(12);
  const events = await made(TOMS);
  expect(events.every((e) => e.title === "Bike rides" && e.madeByHouse && e.description === "Tom's routine · 60 min")).toBe(true);
  // One event for each session, never two for one.
  expect(new Set(events.map((e) => e.session)).size).toBe(12);
  expect(await made("priya@practice.home")).toEqual([]);
  expect(await made("family@practice.home")).toEqual([]);

  // On Week (this week, from Monday), once each, like any other event.
  await page.goto("/week");
  await expect(page.getByRole("button", { name: "Bike rides · Tom's routine · 60 min" })).toHaveCount(3);
  await evidence(page, "RTN-4-week", { fullPage: true });
  await page.goto(`/api/practice/calendar?calendar=${encodeURIComponent(TOMS)}`);
  await evidence(page, "RTN-4-toms-calendar", { fullPage: false });
});
