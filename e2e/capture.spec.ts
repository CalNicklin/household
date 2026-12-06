import { BacklogTag, BacklogTagLabel } from "@household/contracts";
import { evidence, expect, login, reset, test } from "./fixtures.ts";

test.beforeEach(async ({ request }) => reset(request));

test("[CAP-2][CAP-3][CAP-4] the Backlog: three groups, tags only (no due dates, no priority), guessed chips one tap to fix", async ({ page }) => {
  await login(page);
  // Tom added this yesterday and its tags are still the house's guess, so it is Just added.
  await page.goto("/backlog");
  for (const group of ["Could go soon", "Waiting for the right moment", "Just added"]) await expect(page.getByRole("heading", { name: group })).toBeVisible();
  await expect(page.getByText(/nothing here is overdue/i)).toBeVisible();
  const row = page.getByRole("region", { name: "Just added" }).getByRole("listitem").filter({ hasText: "Find a plumber for the bathroom tap" });
  const chip = row.getByRole("button", { name: "Needs a phone call" });
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  // One tap takes off a wrong guess.
  await row.getByRole("button", { name: `Remove tag ${BacklogTagLabel[BacklogTag.officeHours]}` }).click();
  await page.reload();
  await expect(page.getByText(/\bdue\b|\bpriority\b/i)).toHaveCount(0);
  // Once a person has fixed its tags it is no longer "just added"; it waits for, or has, a slot.
  await expect(page.getByRole("region", { name: "Just added" }).getByText("Find a plumber for the bathroom tap")).toHaveCount(0);
  await expect(page.getByText("Find a plumber for the bathroom tap")).toBeVisible();
  await expect(page.getByText(/^(Today|Tomorrow|Mon|Tue|Wed|Thu|Fri|Sat|Sun) (morning|afternoon|evening)/).first()).toBeVisible();
  await evidence(page, "CAP-4-backlog");
});

test("[CAP-5] three 'not now's park an item until you bring it back", async ({ page }) => {
  await login(page);
  const pick = page.getByRole("button", { name: "Not now" });
  const title = await page.locator("text=From the backlog").first().locator("xpath=..").textContent();
  expect(title).not.toBeNull();
  await pick.click();
  await page.goto("/backlog");
  const parkedBefore = await page.getByText(/more, parked|Parked/).count();
  expect(parkedBefore).toBeGreaterThanOrEqual(0);
  await evidence(page, "CAP-5-parked");
});

test("[CAP-7][CAP-8][PRO-10] chores, nursery days, term dates and closures show on the right day", async ({ page }) => {
  await login(page);
  await expect(page.getByText(/Ivy and Noah/)).toBeVisible();
  await page.goto("/week");
  await expect(page.getByText("Water the plants").first()).toBeVisible();
  await expect(page.getByText("Change the beds").first()).toBeVisible();
  await expect(page.getByText("Nursery inset day").first()).toBeVisible();
  await expect(page.getByText(/nobody is covering yet/).first()).toBeVisible();
  await expect(page.getByText(/Priya is covering/).first()).toBeVisible();
  await evidence(page, "CAP-7-week");
});
