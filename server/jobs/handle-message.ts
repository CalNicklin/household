import { DBOS } from "@dbos-inc/dbos-sdk";
import { type ActionKind, AttachmentKind, Channel, type InboundMessage, JobStatus, Limits, type TimerKind } from "@household/contracts";
import { type AgentResult, HouseAgent } from "../agent/agent.ts";
import { isKeyRefused } from "../agent/model.ts";
import { type Effect, Effects } from "../agent/effects.ts";
import { houseRegistry } from "../agent/handlers/index.ts";
import { buildInView, inViewWords } from "../agent/in-view.ts";
import { keep } from "../agent/run.ts";
import { jobScope, type ToolCall } from "../agent/scope.ts";
import { reply } from "../notify/notify.ts";
import type { HeldPhoto } from "../runtime.ts";
import { chatHistory, type ChatTurn, notKept, shownInChat } from "../rules/history.ts";
import { localDate, localTime, longDate, startOfLocalDay } from "../time.ts";
import { jobRuntime } from "./context.ts";
import { modelKeyOf } from "./model-key.ts";
import { applyEffects, type ReplanFailure } from "./effects.ts";
import { runTimer } from "./timers.ts";

type Meta = {
  channel: Channel;
  person: string | null;
  redact: boolean;
  tap: { ref: string; action: ActionKind; value: string | null } | null;
  timer: { timer: TimerKind; scheduledFor: string } | null;
  calendarChange: boolean;
};

type AgentStep = AgentResult & { effects: Effect[]; toolCalls: ToolCall[] };

/** PLT-12: what the house says when its AI provider refuses its key, instead of failing quietly. */
const MODEL_KEY_REFUSED = "I can't think right now: the AI provider refused the house's key. An adult can put in a new one under Settings, then send this again.";

/** PLT-12: the agent's answer, or, when the provider refuses the key, the house saying so. */
async function orKeyRefused(call: () => Promise<AgentResult>): Promise<AgentResult> {
  try {
    return await call();
  } catch (error) {
    if (!isKeyRefused(error)) throw error;
    return { reply: MODEL_KEY_REFUSED, inputTokens: 0, outputTokens: 0, costMicros: 0, intent: "model-key-refused" };
  }
}

/** RTN-2: what the house says when a photo's bytes are gone before its job read them (a restart). */
const PHOTO_LOST = "I couldn't read that photo. Please send it again.";

/** Load what routing needs, but not the words: email text must not land in the workflow's checkpoints (PRV-3). */
async function loadMeta(messageId: string): Promise<Meta> {
  const rt = jobRuntime();
  const m = await rt.system("job").jobs.message({ id: messageId });
  if (m === null) throw new Error(`no message ${messageId}`);
  const settings = await rt.system("job").household.settings();
  const ref = m.attachments.find((a) => a.kind === AttachmentKind.ref);
  const timer = m.attachments.find((a) => a.kind === AttachmentKind.timer);
  return {
    channel: m.channel,
    person: m.person,
    redact: m.channel === Channel.email || !settings.retainMessages,
    tap: ref?.kind === AttachmentKind.ref && ref.action !== undefined ? { ref: ref.ref, action: ref.action, value: ref.value ?? null } : null,
    timer: timer?.kind === AttachmentKind.timer ? { timer: timer.timer, scheduledFor: timer.scheduledFor } : null,
    calendarChange: m.attachments.some((a) => a.kind === AttachmentKind.calendarChange),
  };
}

const LOST = "lost";

/** RTN-1 / RTN-2: a photo's bytes are only in memory; if this process restarted since, they are lost. */
function heldPhoto(m: Pick<InboundMessage, "attachments" | "dedupeKey">): HeldPhoto | typeof LOST | null {
  if (!m.attachments.some((a) => a.kind === AttachmentKind.image)) return null;
  return jobRuntime().photos.get(m.dedupeKey) ?? LOST;
}

/** CAP-10: the day as words and as a date, and the house's own time, so a day or time read from words is right. */
const houseTime = (now: Date, timeZone: string) => `${longDate(localDate(now, timeZone))} (${localDate(now, timeZone)}), ${localTime(now, timeZone)}`;

/**
 * MOM-10: everything this person and the house said in the app today, before this message, so the
 * model reads the day's chat as a chatbot would. Only the app's chat (other channels are their own),
 * and never an email's words (PRV-3).
 */
async function earlierToday(meta: Meta, messageId: string, now: Date): Promise<ChatTurn[]> {
  if (meta.person === null || meta.channel !== Channel.app) return [];
  const rt = jobRuntime();
  const since = startOfLocalDay(localDate(now, rt.timeZone), rt.timeZone).toISOString();
  const exchanges = await rt.system("job").jobs.exchanges({ person: meta.person, since });
  const day = exchanges.filter((e) => e.id === messageId || shownInChat(e)).map((e) => ({ id: e.id, said: e.tap ? null : e.redacted ? notKept : e.text, reply: e.reply?.text ?? null }));
  // limit: chatHistoryChars
  return chatHistory(day, messageId, Limits.chatHistoryChars.value);
}

async function agentStep(jobId: string, messageId: string, meta: Meta): Promise<AgentStep> {
  const rt = jobRuntime();
  const scope = jobScope(rt, jobId, messageId, meta.person, meta.channel);
  const agent = new HouseAgent(scope, await modelKeyOf(rt));
  let result: AgentResult;
  if (meta.tap !== null) {
    const tap = meta.tap;
    result = await orKeyRefused(() => agent.tap(tap.ref, tap.action, tap.value));
  } else {
    const m = await rt.system("job").jobs.message({ id: messageId });
    const text = m?.text ?? "";
    const photo = m === null ? null : heldPhoto(m);
    scope.withPhoto = photo !== null;
    if (photo === LOST) return { reply: PHOTO_LOST, inputTokens: 0, outputTokens: 0, costMicros: 0, intent: "photo-lost", effects: scope.effects, toolCalls: scope.toolCalls };
    const audio = m?.attachments.find((a) => a.kind === AttachmentKind.audio);
    const words = text !== "" ? text : audio?.kind === AttachmentKind.audio ? audio.transcript : "";
    const refAttachment = m?.attachments.find((a) => a.kind === AttachmentKind.ref);
    const now = rt.ports.clock.now();
    // GT-4: what they can name right now, numbered once for the prompt and the tools; the card they replied to is marked (About).
    scope.about = refAttachment?.kind === AttachmentKind.ref ? refAttachment.ref : null;
    const registry = houseRegistry();
    const inView = inViewWords(await buildInView(scope, registry));
    const people = await rt.system("job").household.people();
    const personName = people.find((p) => p.id === meta.person)?.name ?? "someone";
    // PLT-6: the coordinator pulls only this person's memories of this house into the prompt.
    const memory = meta.person === null || meta.channel === Channel.email ? [] : await rt.ports.memory.recall({ household: rt.env.HOUSEHOLD_ID, person: meta.person }, words);
    const earlier = await earlierToday(meta, messageId, now);
    result = await orKeyRefused(() => agent.respond({
      earlier,
      text: words,
      personName,
      channel: meta.channel,
      inView,
      memory,
      photo,
      when: houseTime(now, rt.timeZone),
    }));
    if (meta.person !== null && meta.channel !== Channel.email && words !== "") keep(scope, [Effects.remember(`Said: "${words}"`)]);
  }
  // PRV-3: an email's words never leave the step; only the shop and date recorded by the tool remain.
  const toolCalls = meta.channel === Channel.email ? scope.toolCalls.map((c) => ({ tool: c.tool, kind: c.kind, input: "[email]", output: c.output })) : scope.toolCalls;
  return { ...result, effects: scope.effects, toolCalls };
}

async function dropPhoto(messageId: string): Promise<void> {
  const rt = jobRuntime();
  const m = await rt.system("job").jobs.message({ id: messageId });
  if (m?.attachments.some((a) => a.kind === AttachmentKind.image) === true) rt.photos.drop(m.dedupeKey);
}

/** HOU-170: a failed re-plan is on the job's record, beside the tools that succeeded; it is being retried. */
function replanRecords(failures: readonly ReplanFailure[]): ToolCall[] {
  return failures.map((f) => ({ tool: "replan", input: { date: f.date }, output: { failed: f.error, retrying: true } }));
}

async function handleMessageImpl(messageId: string): Promise<void> {
  const rt = jobRuntime();
  const jobId = DBOS.workflowID ?? `job-${messageId}`;
  const started = Date.now();
  await DBOS.runStep(async () => rt.system("job").jobs.startJob({ id: jobId, messageId, provider: rt.env.MODEL_PROVIDER, model: rt.env.MODEL_ID }), { name: "start" });
  const meta = await DBOS.runStep(() => loadMeta(messageId), { name: "load" });
  let usage = { inputTokens: 0, outputTokens: 0, costMicros: 0 };
  let toolCalls: ToolCall[] = [];
  let intent = "";
  let error: string | null = null;
  try {
    if (meta.timer !== null) {
      intent = `timer:${meta.timer.timer}`;
      usage = await runTimer(jobId, meta.timer.timer, meta.timer.scheduledFor);
    } else if (meta.calendarChange) {
      intent = "calendar-change";
      const changed = await DBOS.runStep(
        async () => {
          const api = rt.system("calendar-sync");
          // HOME-1: every calendar the house reads, each from its own sync token.
          const tokens = await api.calendar.syncTokens();
          const changes = await rt.ports.calendar.changes(tokens);
          const applied = await api.calendar.applySync({
            upserts: changes.upserts,
            deletedExternalIds: changes.deletedExternalIds,
            syncTokens: changes.nextSyncTokens,
            calendarIds: rt.ports.calendar.calendars.map((c) => c.calendarId),
            sharedRead: changes.sharedRead,
          });
          return { ...applied, firstSync: Object.keys(tokens).length === 0 };
        },
        { name: "calendar-sync" },
      );
      // CH-6: only the days the change touched are re-planned.
      const today = localDate(rt.ports.clock.now(), rt.timeZone);
      const days = changed.changedDates.filter((d) => d >= today);
      // HOU-149: the first sync connects the calendar, which today's "Getting started" cards talk about.
      if (changed.firstSync && !days.includes(today)) days.unshift(today);
      const effects = days.map(Effects.replan);
      const applied = await applyEffects(jobId, effects, null);
      usage = { inputTokens: applied.inputTokens, outputTokens: applied.outputTokens, costMicros: applied.costMicros };
      toolCalls = [{ tool: "calendar-sync", input: {}, output: { changedDates: changed.changedDates } }, ...replanRecords(applied.replanFailures)];
    } else {
      const step = await DBOS.runStep(() => agentStep(jobId, messageId, meta), { name: "agent" });
      intent = step.intent;
      toolCalls = step.toolCalls;
      await DBOS.runStep(() => reply(rt, messageId, meta.person, meta.channel, step.reply), { name: "reply" });
      const more = await applyEffects(jobId, step.effects, meta.person);
      toolCalls = [...toolCalls, ...replanRecords(more.replanFailures)];
      usage = { inputTokens: step.inputTokens + more.inputTokens, outputTokens: step.outputTokens + more.outputTokens, costMicros: step.costMicros + more.costMicros };
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  // RTN-2: the photo is let go as soon as its job is over, read or not.
  await DBOS.runStep(async () => dropPhoto(messageId), { name: "drop-photo" });
  if (meta.redact) await DBOS.runStep(async () => rt.system("PRV-3/PRV-5").jobs.redactMessage({ id: messageId }), { name: "redact" });
  await DBOS.runStep(
    async () =>
      rt.system("job").jobs.finishJob({ id: jobId, intent, status: error === null ? JobStatus.succeeded : JobStatus.failed, ...usage, durationMs: Date.now() - started, toolCalls, error }),
    { name: "finish" },
  );
  if (error !== null) throw new Error(error);
}

const handleMessage = DBOS.registerWorkflow(handleMessageImpl, { name: "handleMessage" });

/** The coordinator starts a job and returns; the workflow ID makes a duplicate start a no-op (CH-4). */
export async function startMessageJob(jobId: string, messageId: string): Promise<void> {
  await DBOS.startWorkflow(handleMessage, { workflowID: jobId })(messageId);
}
