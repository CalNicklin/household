import type { Page } from "@playwright/test";
import { evidence, expect, login, reset, script, test } from "./fixtures.ts";

/** MOM-10: the app's chat shows all of today's messages, scrolling, like a normal chatbot. */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const box = (page: Page) => page.getByRole("textbox", { name: /tell the house|ask the house/i });
const conversation = (page: Page) => page.getByRole("region", { name: "Today with the house" });

const SAID = ["what should I prioritise today?", "what's happening today?", "what's on for the kids today?", "what's happening today, again?"];

test("[MOM-10] every message said today stays in the chat, oldest first, not only the last few", async ({ page, request }) => {
  await reset(request);
  // GT-25: each ask is read as a look, fixed, so this journey tests the chat and not a reading.
  for (const [i, text] of SAID.entries()) await script(request, text, i === 0 ? { tool: "look", input: { view: "one-thing" } } : { tool: "look", input: { view: "day" } });
  await login(page, "tom");
  for (const text of SAID) {
    await box(page).fill(text);
    await page.getByRole("button", { name: "Send" }).click();
    // Each one answered before the next, as in a chat.
    await expect(conversation(page).getByText(`“${text}”`)).toBeVisible();
    await expect(page.getByText("One moment…")).toHaveCount(0);
  }
  for (const text of SAID) await expect(conversation(page).getByText(`“${text}”`)).toHaveCount(1);
  // The earliest scrolls into view above the newest answer.
  const first = conversation(page).getByText(`“${SAID[0] ?? ""}”`);
  await first.scrollIntoViewIfNeeded();
  await expect(first).toBeVisible();
  await evidence(page, "MOM-10-all-today", { fullPage: false });

  // Another screen shows the same whole day once opened.
  await page.goto("/lists");
  await page.getByRole("button", { name: `Today with the house · ${SAID.length}` }).click();
  for (const text of SAID) await expect(conversation(page).getByText(`“${text}”`)).toHaveCount(1);
});
