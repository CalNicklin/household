import { ActorKind, Limits, ModelKeySource, Practice, zSetModelKeyOutput, zSettingsView } from "@household/contracts";
import { z } from "zod";
import type { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { HttpEnv } from "../adapters/registry.ts";
import { openText, sealText } from "../db/seal.ts";
import { localDate } from "../time.ts";
import { forgetKeyTries } from "../views/key-tries.ts";
import { planDay } from "./plan-day.ts";
import type { TestHousehold } from "../testing/household.ts";
import { householdWithApp, loginCookie } from "../testing/http.ts";

const zTrpcReply = z.object({ result: z.object({ data: z.unknown() }) });

let h: TestHousehold;
let app: Hono<HttpEnv>;

beforeAll(async () => {
  ({ h, app } = await householdWithApp());
});
afterAll(async () => h.close());

async function setKey(person: string, key: string) {
  const cookie = await loginCookie(app, person);
  const res = await app.request("/api/trpc/setModelKey", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ key }) });
  const body: unknown = await res.json();
  return { status: res.status, body: zTrpcReply.partial().parse(body) };
}

async function settings(person: string) {
  const cookie = await loginCookie(app, person);
  const res = await app.request(`/api/trpc/settings?input=${encodeURIComponent("{}")}`, { headers: { cookie } });
  const body: unknown = await res.json();
  return zSettingsView.parse(zTrpcReply.parse(body).result.data);
}

const replyTo = async (a: { messageId: string }) => (await h.rt.system("t").jobs.replyFor({ id: a.messageId }))?.text ?? "";

describe("PLT-12: an adult replaces the house's AI key from Settings, with no server access", () => {
  test("[PLT-12] with no key set in the app, Settings says the server's key is in use, and an adult may change it", async () => {
    const view = await settings("tom");
    expect(view.modelKey).toEqual({ source: ModelKeySource.server, provider: "practice", last4: null, changedAt: null, changedBy: null, canChange: true });
  });

  test("[PLT-12] a key the provider refuses is not kept: nothing changes", async () => {
    const { status, body } = await setKey("tom", Practice.modelKeys.refused);
    expect(status).toBe(200);
    expect(zSetModelKeyOutput.parse(body.result?.data)).toEqual({ result: "refused", said: "401: invalid x-api-key" });
    expect(await h.rt.system("t").household.modelKeyStatus()).toBeNull();
  });

  test("[PLT-12] a key the provider knows but won't serve (no credit) is not kept, and is told apart from a refused one", async () => {
    const { body } = await setKey("priya", Practice.modelKeys.noCredit);
    expect(zSetModelKeyOutput.parse(body.result?.data)).toEqual({ result: "rejected", said: "400: Your credit balance is too low to access the API." });
    expect(await h.rt.system("t").household.modelKeyStatus()).toBeNull();
  });

  test("[PLT-12] a key the provider takes is kept sealed, never shown again: only its last four, when and by whom", async () => {
    const { body } = await setKey("tom", Practice.modelKeys.good);
    expect(zSetModelKeyOutput.parse(body.result?.data)).toEqual({ result: "ok", said: null });
    const view = await settings("priya");
    expect(view.modelKey).toMatchObject({ source: ModelKeySource.settings, last4: Practice.modelKeys.good.slice(-4), changedBy: "Tom", canChange: true });
    expect(JSON.stringify(view)).not.toContain(Practice.modelKeys.good);
    // Stored only sealed with the server's storage key.
    const sealed = await h.rt.system("t").household.sealedModelKey();
    expect(sealed).not.toBeNull();
    expect(sealed).not.toContain(Practice.modelKeys.good);
    expect(openText(h.rt.env.STORAGE_KEY, sealed ?? "")).toBe(Practice.modelKeys.good);
  });

  test("[PLT-12] it is used from the next message, with no restart", async () => {
    expect(await replyTo(await h.sayAndWait("we're out of milk", { person: "tom" }))).not.toMatch(/refused the house's key/);
  });

  test("[PLT-12] when the provider refuses the key, the house's reply says so and points to Settings, instead of failing quietly", async () => {
    await h.rt.as({ kind: ActorKind.person, person: "tom" }).household.storeModelKey({ sealed: sealText(h.rt.env.STORAGE_KEY, Practice.modelKeys.refused), last4: "used" });
    const { messageId } = await h.sayAndWait("we're out of bread", { person: "tom" });
    expect(await replyTo({ messageId })).toBe("I can't think right now: the AI provider refused the house's key. An adult can put in a new one under Settings, then send this again.");
    const job = (await h.rt.system("t").jobs.recentJobs()).find((j) => j.intent === "model-key-refused");
    expect(job?.status).toBe("succeeded");
    // Put back a working one: the next message is answered again.
    await setKey("priya", Practice.modelKeys.good);
    expect(await replyTo(await h.sayAndWait("we're out of eggs", { person: "priya" }))).not.toMatch(/refused the house's key/);
  });

  test("[PLT-12] with the house's key refused, the morning plan still goes out from the rules", async () => {
    await h.rt.as({ kind: ActorKind.person, person: "tom" }).household.storeModelKey({ sealed: sealText(h.rt.env.STORAGE_KEY, Practice.modelKeys.refused), last4: "used" });
    const warn = vi.spyOn(console, "warn");
    const date = localDate(h.rt.ports.clock.now(), h.rt.timeZone);
    try {
      await planDay(date, "test", null);
      expect(warn.mock.calls.some(([line]) => typeof line === "string" && line.includes('"plan-model-key-refused"'))).toBe(true);
    } finally {
      warn.mockRestore();
    }
    expect(await h.rt.system("t").plans.latest({ date })).not.toBeNull();
  });

  test("[PLT-12] a stored key that no longer opens (the storage key changed) is never shown: the server's key is used and the house still answers", async () => {
    await h.rt.as({ kind: ActorKind.person, person: "tom" }).household.storeModelKey({ sealed: sealText("ab".repeat(32), Practice.modelKeys.good), last4: "good" });
    expect(await replyTo(await h.sayAndWait("we're out of rice", { person: "tom" }))).not.toMatch(/refused the house's key|didn't go through/);
    // Settings says so, so an adult knows to put it in again.
    expect((await settings("priya")).modelKey).toMatchObject({ source: ModelKeySource.unreadable, last4: "good" });
    await setKey("tom", Practice.modelKeys.good);
    expect((await settings("priya")).modelKey.source).toBe(ModelKeySource.settings);
  });

  test("[PLT-12][PRV-1] only an adult can change it: not a child, not the system, not a job", async () => {
    const sealed = sealText(h.rt.env.STORAGE_KEY, Practice.modelKeys.good);
    await expect(h.rt.as({ kind: ActorKind.person, person: "ivy" }).household.storeModelKey({ sealed, last4: "good" })).rejects.toThrow(/only an adult/);
    await expect(h.rt.system("t").household.storeModelKey({ sealed, last4: "good" })).rejects.toThrow(/only a person/);
    await expect(h.rt.as({ kind: ActorKind.agent, job: "j", onBehalfOf: "tom", message: "m" }).household.storeModelKey({ sealed, last4: "good" })).rejects.toThrow(/only a person/);
    // Without a login, the house's settings can't be reached at all (PRV-6).
    const res = await app.request("/api/trpc/setModelKey", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: Practice.modelKeys.good }) });
    expect(res.status).toBe(401);
  });

  test("[PLT-12] each person can try exactly a few keys an hour, then is told to wait, and nothing changes", async () => {
    forgetKeyTries(h.rt);
    const before = await h.rt.system("t").household.modelKeyStatus();
    const statuses: number[] = [];
    for (let i = 0; i <= Limits.modelKeyChecksPerHour.value; i++) statuses.push((await setKey("priya", Practice.modelKeys.refused)).status);
    expect(statuses).toEqual([...Array.from({ length: Limits.modelKeyChecksPerHour.value }, () => 200), 429]);
    expect(await h.rt.system("t").household.modelKeyStatus()).toEqual(before);
    // Someone else in the house still can; the window itself is tested in server/rules/tries.test.ts.
    expect((await setKey("tom", Practice.modelKeys.good)).status).toBe(200);
  });

  test("[PLT-12] the sealed key opens only with the server's storage key", () => {
    const sealed = sealText(h.rt.env.STORAGE_KEY, "a-key");
    expect(() => openText("ff".repeat(32), sealed)).toThrow(/auth/i);
  });
});
