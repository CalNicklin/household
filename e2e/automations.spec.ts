import { readFileSync } from "node:fs";
import { expect, ownStack, phone, reset, test, timer } from "./fixtures.ts";

test.beforeEach(async ({ request }) => reset(request));

test("[AUT-2][AUT-7] the shopping helper runs sealed, with its own login; a second helper is just another folder", async ({ request }) => {
  const tasks = await request.get(`http://localhost:${ownStack().helper}/tasks`, { headers: { Authorization: `Bearer ${readFileSync(ownStack().helperTokenFile, "utf8")}` } });
  expect(tasks.ok()).toBe(true);
  expect(JSON.stringify(await tasks.json())).toContain("shopping");
  expect((await request.get(`http://localhost:${ownStack().helper}/tasks`)).status()).toBe(401);
  const env = await request.get("/api/practice/now");
  expect(await env.text()).not.toContain("practice-shopper");
});

test("[AUT-5] the day before delivery, a summary of the basket and what was added since you last looked, with a link to change it", async ({ request }) => {
  await timer(request, "basket-summary", "2026-11-02T18:00:00.000Z");
  const summary = (await phone(request, "1001")).find((m) => m.text.startsWith("Tomorrow's shop"));
  expect(summary?.text).toMatch(/Bananas x5/);
  expect(summary?.text).toMatch(/Change it: http/);
});
