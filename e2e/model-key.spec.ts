import { Practice } from "@household/contracts";
import { evidence, expect, login, reset, test } from "./fixtures.ts";

/**
 * PLT-12: an adult replaces the house's AI provider key from Settings on their phone, with no server
 * access. A key the provider refuses is not kept; one it takes is kept and never shown again.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test("[PLT-12] replace the house's AI key from Settings on a phone: a refused key changes nothing, a good one is kept and never shown again", async ({ page, request }) => {
  await reset(request);
  await login(page, "tom");
  await page.goto("/settings");
  const section = page.getByRole("region", { name: "The house's AI key" });
  await expect(section.getByText("Using the key set on the server.")).toBeVisible();

  const field = section.getByLabel("New key");
  await expect(field).toHaveAttribute("type", "password");
  await field.fill(Practice.modelKeys.refused);
  await section.getByRole("button", { name: "Try and save" }).click();
  await expect(section.getByText("The AI provider refused that key, so nothing changed. Check you copied all of it.")).toBeVisible();
  // What the provider said, so a key that won't work can be told apart from a slip; never the key itself.
  await expect(section.getByText("The AI provider said: 401: invalid x-api-key")).toBeVisible();
  await expect(section.getByText("Using the key set on the server.")).toBeVisible();
  await section.scrollIntoViewIfNeeded();
  await evidence(page, "PLT-12-refused", { fullPage: false });

  await field.fill(Practice.modelKeys.good);
  await section.getByRole("button", { name: "Try and save" }).click();
  await expect(section.getByText("Saved. The house uses it from the next message.")).toBeVisible();
  await expect(section.getByText(new RegExp(`^Using the key ending ${Practice.modelKeys.good.slice(-4)}, put in by Tom on `))).toBeVisible();
  await expect(field).toHaveValue("");
  await expect(page.getByText(Practice.modelKeys.good)).toHaveCount(0);
  await section.scrollIntoViewIfNeeded();
  await evidence(page, "PLT-12-saved", { fullPage: false });
});

test("[PLT-12] when the provider refuses the house's key in use, the reply says so and points to Settings", async ({ page, request }) => {
  await reset(request);
  await login(page, "tom");
  await page.goto("/settings");
  const section = page.getByRole("region", { name: "The house's AI key" });
  // A key that works when tried, then is revoked at the provider.
  await section.getByLabel("New key").fill(Practice.modelKeys.revoked);
  await section.getByRole("button", { name: "Try and save" }).click();
  await expect(section.getByText("Saved. The house uses it from the next message.")).toBeVisible();

  await page.goto("/");
  await page.getByRole("textbox", { name: /tell the house|ask the house/i }).fill("we're out of milk");
  await page.getByRole("button", { name: "Send" }).click();
  const reply = page.getByText("I can't think right now: the AI provider refused the house's key. An adult can put in a new one under Settings, then send this again.");
  await expect(reply).toBeVisible();
  await expect(page.getByText("That didn't go through")).toHaveCount(0);
  await evidence(page, "PLT-12-refused-reply", { fullPage: false });
});
