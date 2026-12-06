import { Limits } from "@household/contracts";
import type { Page } from "@playwright/test";
import { evidence, expect, login, reset, test } from "./fixtures.ts";

/**
 * HOU-179: the Backlog's "…" menu on an active item has Done (with Undo, as Delete) and Pencil it in
 * (HOU-178's path, from the Backlog), as Cal asked on Tuesday 3 November at 16:32. The items are the
 * practice household's own: one seeded just now, its tags still guessed, so it is Just added, and one
 * that could go soon and is not Tuesday's own offer.
 */
const ITEM = "Descale the coffee machine";
const SOON = "Bleed the radiators";
const TUESDAY_AFTERNOON = "2026-11-03T16:32:00.000Z";
const GROUPS = ["Could go soon", "Waiting for the right moment", "Just added"] as const;

test.beforeEach(async ({ request }) => reset(request, TUESDAY_AFTERNOON));

const group = (page: Page, name: (typeof GROUPS)[number]) => page.getByRole("region", { name, exact: true });
const rowIn = (page: Page, name: (typeof GROUPS)[number], text = ITEM) => group(page, name).getByRole("listitem").filter({ has: page.getByText(text, { exact: true }) });
const onBacklog = (page: Page) => page.getByRole("region", { name: /^(Could go soon|Waiting for the right moment|Just added)$/ }).getByText(ITEM, { exact: true });
const toast = (page: Page) => page.getByRole("status", { name: "Done" });

async function choose(page: Page, name: (typeof GROUPS)[number], entry: string, text = ITEM) {
  const menu = rowIn(page, name, text).getByRole("button", { name: `Actions for ${text}` });
  const box = await menu.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  await menu.click();
  await page.getByRole("menuitem", { name: entry, exact: true }).click();
}

async function added(page: Page) {
  await page.goto("/backlog");
  await expect(rowIn(page, "Just added")).toBeVisible();
}

test("[PRV-1][CAP-4] Done on a Just added item takes it off with Undo; left, it is done and on no screen (HOU-179)", async ({ page }) => {
  await page.clock.install();
  await login(page);
  await added(page);
  await rowIn(page, "Just added").scrollIntoViewIfNeeded();
  await evidence(page, "HOU-179-backlog-just-added");

  // Done, then Undo: nothing was sent, so it is still there after a reload.
  await choose(page, "Just added", "Done");
  await expect(onBacklog(page)).toHaveCount(0);
  await expect(toast(page)).toContainText(`Done: “${ITEM}”`);
  await evidence(page, "HOU-179-done-with-undo");
  const undo = toast(page).getByRole("button", { name: "Undo" });
  const box = await undo.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  await undo.click();
  await expect(toast(page)).toHaveCount(0);
  await expect(rowIn(page, "Just added")).toBeVisible();
  await page.reload();
  await expect(rowIn(page, "Just added")).toBeVisible();

  // Done and left: once the Undo window passes, the house says it's off the list.
  await choose(page, "Just added", "Done");
  // limit: undoWindowMs
  await page.clock.fastForward(Limits.undoWindowMs.value);
  await expect(toast(page)).toHaveCount(0);
  await expect(page.getByRole("status", { name: "The house's answer" })).toContainText(`Nice. "${ITEM}" is off the list.`);
  await evidence(page, "HOU-179-done-off-the-list");
  await page.reload();
  await expect(group(page, "Just added")).toBeVisible();
  await expect(onBacklog(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Show parked" }).click();
  await expect(page.getByRole("region", { name: "Parked", exact: true }).getByText(ITEM, { exact: true })).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Tuesday 3 November" })).toBeVisible();
  await expect(page.locator(".ds-card").filter({ hasText: ITEM })).toHaveCount(0);
  await page.goto("/week");
  await expect(page.getByRole("region", { name: "Tuesday 3 November" })).toBeVisible();
  await expect(page.getByRole("region", { name: / November$/ }).getByText(ITEM)).toHaveCount(0);
});

test("[PRO-8][PRO-6][CAP-4] Pencil it in from the Backlog gives an item a slot, says when, shows it on that day in Week and under Could go soon, and leaves Tuesday's own offer (HOU-179)", async ({ page }) => {
  await login(page);
  // Tuesday's own offer, made this morning.
  const offer = page.locator(".ds-card").filter({ has: page.getByRole("button", { name: "Pencil it in" }) });
  await expect(offer.first()).toBeVisible();
  const offered = (await offer.first().locator(".ds-card__title").first().textContent())?.trim() ?? "";
  expect(offered).not.toBe(SOON);
  await page.goto("/backlog");
  await expect(rowIn(page, "Could go soon", SOON)).toBeVisible();

  await choose(page, "Could go soon", "Pencil it in", SOON);
  const reply = page.getByText(new RegExp(`^Pencilled in for (this|tomorrow|\\w+day) (morning|afternoon|evening): ${SOON}\\.`));
  await expect(reply).toBeVisible();
  await evidence(page, "HOU-179-pencilled-from-backlog");
  const line = ((await reply.textContent()) ?? "").split(":")[0] ?? "";

  // Could go soon, with its pencilled line; its menu now says Move.
  await page.reload();
  await expect(rowIn(page, "Could go soon", SOON).getByText(line, { exact: true })).toBeVisible();
  await rowIn(page, "Could go soon", SOON).getByRole("button", { name: `Actions for ${SOON}` }).click();
  await expect(page.getByRole("menuitem", { name: "Move", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Pencil it in", exact: true })).toHaveCount(0);
  await evidence(page, "HOU-179-could-go-soon-move");
  await page.keyboard.press("Escape");

  // On that day in Week.
  await page.goto("/week");
  const pencilled = page.getByRole("button", { name: `${SOON} · ${line}` });
  await expect(pencilled).toBeVisible();
  await pencilled.scrollIntoViewIfNeeded();
  await evidence(page, "HOU-179-week-pencilled", { fullPage: false });

  // PRO-6: Tuesday's own offer is still there, still to be pencilled in.
  await page.goto("/");
  await expect(page.locator(".ds-card").filter({ hasText: offered }).getByRole("button", { name: "Pencil it in" })).toBeVisible();
});
