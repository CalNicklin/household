import { DBOS } from "@dbos-inc/dbos-sdk";
import { TimerKind } from "@household/contracts";
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
import { resetPractice } from "../../practice/seed.ts";
import { acceptTimer } from "../coordinator/accept.ts";
import { loadEnv } from "../env.ts";
import { eventually, testHousehold, type TestHousehold } from "../testing/household.ts";
import { agentTools } from "../testing/tools.ts";
import { atLocal } from "../time.ts";
import { launchJobs, stopJobs, waitForJob } from "./launch.ts";

let h: TestHousehold;
let stepOneRuns = 0;
const gate: { release: (() => void) | null } = { release: null };
const crashy = DBOS.registerWorkflow(
  async () => {
    await DBOS.runStep(async () => {
      stepOneRuns += 1;
    }, { name: "one" });
    await DBOS.runStep(() => new Promise<void>((resolve) => (gate.release = resolve)), { name: "two" });
    return "done";
  },
  { name: "crashyTestWorkflow" },
);

beforeAll(async () => {
  h = await testHousehold();
});
afterAll(async () => h.close());

describe("Platform", () => {
  test("[PLT-2] a job is a DBOS workflow: a worker that stops mid-job resumes from the last completed step", async () => {
    await DBOS.startWorkflow(crashy, { workflowID: "crash-1" })();
    await eventually(() => gate.release !== null);
    // The worker goes away mid-step two…
    await stopJobs();
    gate.release = null;
    // …and a new one picks the job up without repeating step one.
    await launchJobs(h.rt);
    await eventually(() => gate.release !== null);
    const resume: (() => void) | null = Reflect.get(gate, "release");
    resume?.();
    expect(await DBOS.retrieveWorkflow("crash-1").getResult()).toBe("done");
    expect(stepOneRuns).toBe(1);
  });

  test("[PLT-5][GT-6] one agent with exactly seven generic tools, none named after a feature, over handlers for the house database, calendar, lists app, weather and daylight, parcels and messages", async () => {
    const { tools, registry } = await agentTools(h.rt, "priya");
    expect(Object.keys(tools).sort()).toEqual(["act", "add", "change", "confirm", "look", "remove", "schedule"]);
    expect(registry.all().map((x) => x.kind).sort()).toEqual(["adult", "backlog", "booking", "card", "contact", "day", "day-status", "delivery", "list-item", "one-thing", "reminder", "routine", "shop"]);
  });

  test("[QA-10] once a week one message: what it suggested, what we accepted and dismissed, and what it cost", async () => {
    const a = await acceptTimer(h.rt, TimerKind.weekly, atLocal("2026-11-08", 18, 0, "Europe/London"));
    await waitForJob(a.jobId);
    const weekly = h.ports.messenger.sent.filter((m) => m.text.startsWith("This week I suggested"));
    expect(weekly.map((m) => m.address).sort()).toEqual(["1001", "1002"]);
    expect(weekly[0]?.text).toMatch(/^This week I suggested \d+ things\. You accepted \d+ and dismissed \d+\. It cost \$\d+\.\d\d\.$/);
  });

  test("[FB-6] seeding the practice household is one command and takes under ten seconds", async () => {
    const env = loadEnv({ DATABASE_URL: inject("databaseUrl"), DB_PREFIX: `seed${inject("runId")}` });
    const t0 = Date.now();
    await resetPractice(env);
    expect(Date.now() - t0).toBeLessThan(10_000);
    const { dropDatabases } = await import("../db/index.ts");
    await dropDatabases(env.DATABASE_URL, env.DB_PREFIX);
  });
});
