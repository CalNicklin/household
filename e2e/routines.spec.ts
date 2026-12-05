import type { Browser, Page } from "@playwright/test";
import { practicePhoto } from "../practice/photo.ts";
import { evidence, expect, login, reset, test } from "./fixtures.ts";

/**
 * RTN-1: in the app's chat, say what you want to do regularly, or send a photo of a written list, and
 * ask the house to schedule it. It says what it understood; you change any part or say yes, all in the chat.
 */
const SIZES = {
  ipad: { viewport: { width: 1180, height: 820 } },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true },
} as const;

async function open(browser: Browser, size: keyof typeof SIZES, baseURL: string | undefined): Promise<Page> {
  const ctx = await browser.newContext({ ...SIZES[size], ...(baseURL === undefined ? {} : { baseURL }) });
  const page = await ctx.newPage();
  await login(page, "tom");
  return page;
}

const engine = () => (test.info().project.name === "ipad" ? "" : `-${test.info().project.name}`);
const box = (page: Page) => page.getByRole("textbox", { name: /tell the house|ask the house/i });

async function say(page: Page, text: string): Promise<void> {
  await box(page).fill(text);
  await page.getByRole("button", { name: "Send" }).click();
}

for (const size of ["ipad", "phone"] as const) {
  test(`[RTN-1] say it in the chat, hear what the house understood, change two parts by saying so, and say yes (${size})`, async ({ browser, request, baseURL }) => {
    await reset(request);
    const page = await open(browser, size, baseURL);
    await say(page, "Schedule guitar practice, three times a week, about 30 minutes");
    await expect(page.getByText("Here's what I understood: Guitar practice, 3 times a week, 30 min. Shall I save it, or is there anything to change?")).toBeVisible();

    await say(page, "make it four times a week");
    await expect(page.getByText("Changed: Guitar practice, 4 times a week, 30 min. Shall I save it, or is there anything to change?")).toBeVisible();
    await say(page, "evenings only");
    await expect(page.getByText("Changed: Guitar practice, 4 times a week, 30 min, evenings. Shall I save it, or is there anything to change?")).toBeVisible();

    await say(page, "yes");
    const saved = page.getByText("Saved as your routine: Guitar practice.");
    await expect(saved).toBeVisible();
    await expect(saved).toBeInViewport();
    // The chat is the only place it happened: no card, no buttons for it.
    await expect(page.getByRole("button", { name: /save/i })).toHaveCount(0);
    await evidence(page, `RTN-1-chat-${size}${engine()}`, { fullPage: false });
    await page.context().close();
  });
}

test("[RTN-1][RTN-2] send a photo of a written list: the house reads each line back, and 'no' saves nothing", async ({ browser, request, baseURL }) => {
  await reset(request);
  const page = await open(browser, "phone", baseURL);
  const photo = practicePhoto("Guitar - 3x a week, 30 min\nBike ride, weekends, in daylight, 2 hours\nStretching every day 15 minutes");
  await page.locator('input[type="file"]').setInputFiles({ name: "plan.png", mimeType: "image/png", buffer: Buffer.from(photo) });
  await expect(page.getByText("Photo attached")).toBeVisible();
  await say(page, "schedule these in for me on a weekly basis");
  await expect(page.getByText("Photo attached")).toHaveCount(0);

  await expect(
    page.getByText(
      "Here's what I understood: Guitar, 3 times a week, 30 min; Bike ride, once a week, 2 hours, in daylight and weekends; Stretching, every day, 15 min. Shall I save them, or is there anything to change?",
    ),
  ).toBeVisible();
  await say(page, "make it 45 minutes");
  await expect(page.getByText("Which one? Guitar, Bike ride or Stretching.")).toBeVisible();
  await say(page, "no, forget it");
  await expect(page.getByText("OK, I haven't saved them.")).toBeVisible();
  await evidence(page, "RTN-1-photo", { fullPage: false });
  await page.context().close();
});
