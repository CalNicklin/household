import { DBOS } from "@dbos-inc/dbos-sdk";
import { Limits, type LocalDate, type LongStep, type NotifyInput, zLongStep, zLongStepReport } from "@household/contracts";
import { longStepKey, runLongStep } from "../agent/long-steps.ts";
import { type Effect, replanned } from "../agent/effects.ts";
import { messageSitter, notify } from "../notify/notify.ts";
import { longDate } from "../time.ts";
import { jobRuntime } from "./context.ts";
import { planDay } from "./plan-day.ts";
import { sessionsToCalendars } from "./session-calendar.ts";

type Usage = { inputTokens: number; outputTokens: number; costMicros: number };
/** HOU-170: a re-plan that failed, for the job's record; it is being retried in the background. */
export type ReplanFailure = { date: LocalDate; error: string };

/** Effects of one type, in the order they were returned. */
const ofType = <T extends Effect["type"]>(effects: readonly Effect[], type: T) => effects.filter((e): e is Extract<Effect, { type: T }> => e.type === type);

/**
 * GT-15: the one runner. Durable follow-through: re-plans, child workflows, messages. Each is its own
 * checkpointed step. The one path every handler's effects take, a long step's included, so their cost
 * lands on `jobId`. Applied by kind, in the order the house has always done them.
 */
export async function applyEffects(jobId: string, effects: readonly Effect[], person: string | null, trigger = `job:${jobId}`): Promise<Usage & { replanFailures: ReplanFailure[] }> {
  const rt = jobRuntime();
  const totals = { inputTokens: 0, outputTokens: 0, costMicros: 0, replanFailures: [] as ReplanFailure[] };
  for (const c of ofType(effects, "closeRef")) await DBOS.runStep(async () => rt.system("PRO-9").jobs.closeNotificationsForRef({ ref: c.ref, status: c.status }), { name: `close:${c.ref}` });
  const notes: NotifyInput[] = ofType(effects, "notify").map((n) => n.notify);
  for (const n of notes) await DBOS.runStep(async () => notify(rt, n, jobId), { name: `notify:${n.key}` });
  for (const s of ofType(effects, "sitterAsk"))
    await DBOS.runStep(
      async () => {
        const people = await rt.system("sitter").household.people();
        const from = people.find((p) => p.id === s.from)?.name ?? "We";
        await messageSitter(rt, s.sitter, `Hi ${s.sitter}, are you free to babysit on ${longDate(s.date)} in the evening? — ${from} (sent from our household app)`);
      },
      { name: `sitter:${s.sitter}:${s.date}` },
    );
  // RTN-4: sessions just placed go on their owners' calendars; one that can't is tried again within the hour.
  if (ofType(effects, "sessionsToCalendar").length > 0)
    await DBOS.runStep(
      async () => {
        try {
          await sessionsToCalendars(rt);
        } catch (error) {
          console.warn(JSON.stringify({ event: "routine-calendar-write-failed", error: error instanceof Error ? error.message : String(error) }));
        }
      },
      { name: "sessions-to-calendar" },
    );
  if (person !== null) for (const [i, m] of ofType(effects, "remember").entries()) await DBOS.runStep(async () => rt.ports.memory.retain({ household: rt.env.HOUSEHOLD_ID, person }, m.text), { name: `remember:${i}` });
  const dates: LocalDate[] = replanned(effects);
  for (const date of dates) {
    // HOU-170: what the tools did stands whatever happens here. A failed re-plan is recorded on the
    // job and tried again in the background; the hourly timer re-plans today in any case.
    try {
      const r = await planDay(date, trigger, jobId);
      totals.inputTokens += r.inputTokens;
      totals.outputTokens += r.outputTokens;
      totals.costMicros += r.costMicros;
    } catch (e) {
      totals.replanFailures.push({ date, error: e instanceof Error ? e.message : String(e) });
      // Keyed by trigger too: a long step's re-plan of the same date later gets its own retry.
      // limit: replanRetryDelayMs
      await DBOS.startWorkflow(retryReplan, { workflowID: `${jobId}:replan:${date}:${trigger}` })(date, trigger, jobId, Limits.replanRetryDelayMs.value);
    }
  }
  // PLT-10: long tool calls are child workflows. They report back to this job; the coordinator never waits.
  for (const { step: s } of ofType(effects, "long")) await DBOS.startWorkflow(longToolCall, { workflowID: `${jobId}:${s.tool}:${longStepKey(s)}` })(s, jobId, person);
  return totals;
}

/**
 * PLT-10: one child workflow for every tool's long step. The step runs checkpointed, its effects go
 * through `applyEffects` on the job that asked, and it reports back to that job, which never waits.
 */
async function longToolCallImpl(step: LongStep, parentJob: string, person: string | null): Promise<void> {
  const rt = jobRuntime();
  // The step and its report cross DBOS's serialised boundary; both are checked against their contracts.
  const checked = zLongStep.parse(step);
  const { effects, report } = await DBOS.runStep(async () => {
    const r = await runLongStep(rt, checked, person);
    return { effects: r.effects, report: zLongStepReport.parse(r.report) };
  }, { name: checked.tool });
  const usage = await applyEffects(parentJob, effects, person, `${checked.tool}:${report.key}`);
  // HOU-170: the parent job has usually finished by now, so a failed re-plan is logged here (it is being retried).
  for (const f of usage.replanFailures) console.warn(JSON.stringify({ event: "replan-failed", job: parentJob, tool: checked.tool, date: f.date, error: f.error, retrying: true }));
  await DBOS.send(parentJob, report, checked.tool);
  if (usage.inputTokens === 0 && usage.outputTokens === 0 && usage.costMicros === 0) return;
  // QA-8 / QA-10: the parent writes its own totals when it finishes, so add ours after that. A job that
  // failed still recorded its totals, so its error is not this workflow's.
  try {
    await DBOS.retrieveWorkflow(parentJob).getResult();
  } catch {
    // The parent's error is on its own job row.
  }
  // Keyed by this workflow, so a usage step that re-runs after a crash adds nothing the second time.
  const source = DBOS.workflowID ?? `${parentJob}:${checked.tool}:${report.key}`;
  await DBOS.runStep(async () => rt.system("QA-8").jobs.addJobUsage({ id: parentJob, source, ...usage }), { name: "usage" });
}

const longToolCall = DBOS.registerWorkflow(longToolCallImpl, { name: "longToolCall" });

/**
 * HOU-170: a re-plan a job asked for that failed, tried again after a wait, a few times. Its usage
 * lands on the job that asked, after that job has written its own totals (as `longToolCall` does).
 */
async function retryReplanImpl(date: LocalDate, trigger: string, parentJob: string, delayMs: number): Promise<boolean> {
  const rt = jobRuntime();
  // limit: replanRetries
  for (let i = 0; i < Limits.replanRetries.value; i++) {
    await DBOS.sleep(delayMs);
    let usage: Usage;
    try {
      usage = await planDay(date, `${trigger}:retry`, parentJob);
    } catch {
      continue;
    }
    try {
      await DBOS.retrieveWorkflow(parentJob).getResult();
    } catch {
      // The parent's error is on its own job row.
    }
    const source = DBOS.workflowID ?? `${parentJob}:replan:${date}:${trigger}`;
    const { inputTokens, outputTokens, costMicros } = usage;
    if (inputTokens + outputTokens + costMicros > 0) await DBOS.runStep(async () => rt.system("QA-8").jobs.addJobUsage({ id: parentJob, source, inputTokens, outputTokens, costMicros }), { name: "usage" });
    return true;
  }
  return false;
}

export const retryReplan = DBOS.registerWorkflow(retryReplanImpl, { name: "retryReplan" });
