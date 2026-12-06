import { readFileSync, writeFileSync } from "node:fs";
import { AttachmentKind, Channel, ModelKeyCheck, PhotoMediaType, type Reminder, type Routine, RoutineStatus, Weekday, WeekdayOrder, zIsoDateTime, zLocalDate, zLocalTime, zReminderStatus, zWeekday } from "@household/contracts";
import { chromium } from "playwright";
import { z } from "zod";
import { practicePorts } from "../practice/fakes.ts";
import { withWords } from "../practice/photo.ts";
import { resetPractice } from "../practice/seed.ts";
import { tryModelKey } from "../server/agent/model.ts";
import { accept } from "../server/coordinator/accept.ts";
import { loadEnv } from "../server/env.ts";
import { launchJobs, stopJobs, waitForJob } from "../server/jobs/launch.ts";
import { daysAllowed } from "../server/rules/routine.ts";
import { createRuntime } from "../server/runtime.ts";
import { ensurePostgres } from "../server/testing/postgres.ts";
import { addLocalDays, localDate, weekdayOf } from "../server/time.ts";

/**
 * `pnpm eval`: whole conversations, from `practice/evals/*.json`, sent through the real message path
 * (accept, the job, the agent, its tools) to a real model, each on a fresh practice household, and
 * graded on what is saved and placed at the end, not on which words or tools the model chose. Never part
 * of `pnpm check`: CI never calls a model. It only runs against a Postgres on this machine.
 *
 *   node scripts/eval.ts [--set dev|held-out] [--case <id>] [--out report.md]
 *
 * with ANTHROPIC_API_KEY already in the environment (exported from a file, never typed on the command
 * line); the script never prints it. MODEL_PROVIDER and MODEL_ID choose the model (default anthropic /
 * claude-opus-5-5); MODEL_PROVIDER=practice runs the same cases on the practice model. Its exit code is 0
 * when every case passed, 1 when any failed, 2 when the model couldn't be used.
 */
const zExpectRoutine = z.object({
  title: z.string(),
  timesPerWeek: z.number().int().optional(),
  minutes: z.number().int().optional(),
  /** Days it must never be on: neither allowed by the routine nor holding a session this week. */
  notOn: z.array(zWeekday).optional(),
  /** Sessions placed this week. */
  sessions: z.number().int().optional(),
});
/** CAP-10 / HOU-174: a reminder the person asked for, as it should be at the end. `text` is a pattern. */
const zExpectReminder = z.object({
  text: z.string(),
  date: zLocalDate.optional(),
  /** "HH:MM", or null for one with no time. */
  time: zLocalTime.nullable().optional(),
  for: z.array(z.string()).optional(),
  status: zReminderStatus.optional(),
});
const zCase = z.object({
  id: z.string(),
  set: z.enum(["dev", "held-out"]),
  source: z.string(),
  person: z.string(),
  /** When the conversation starts (an ISO time); the practice household's start when left out. */
  at: zIsoDateTime.optional(),
  turns: z.array(z.object({ text: z.string(), photo: z.array(z.string()).optional() })).min(1),
  expect: z.object({
    routines: z.array(zExpectRoutine).default([]),
    onlyThese: z.boolean().optional(),
    maxSessionsPerDay: z.number().int().optional(),
    reminders: z.array(zExpectReminder).optional(),
    /** No reminder asked for in the conversation other than those expected. */
    onlyTheseReminders: z.boolean().optional(),
  }),
});
const zCases = z.object({ about: z.string(), cases: z.array(zCase) });
type Case = z.infer<typeof zCase>;

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
};
const only = { set: arg("set"), case: arg("case") };
const out = arg("out");
const cases = ["routines", "reminders"]
  .flatMap((file) => zCases.parse(JSON.parse(readFileSync(new URL(`../practice/evals/${file}.json`, import.meta.url), "utf8"))).cases)
  .filter((c) => (only.set === undefined || c.set === only.set) && (only.case === undefined || c.id === only.case));
if (cases.length === 0) throw new Error("no eval case matches");

const model = { MODEL_PROVIDER: process.env["MODEL_PROVIDER"] ?? "anthropic", MODEL_ID: process.env["MODEL_ID"] ?? "claude-opus-5-5" };
const KEY_FOR: Record<string, string> = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" };
const keyName = KEY_FOR[model.MODEL_PROVIDER];
const pg = await ensurePostgres();
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(pg.url).hostname)) throw new Error("eval only runs against a Postgres on this machine");
const env = loadEnv({ DATABASE_URL: pg.url, DB_PREFIX: `eval_${model.MODEL_ID.replace(/\W/g, "_")}`, PRACTICE: "true", ...model });

/** Refuse before any case runs when the model can't be asked: a missing or refused key is never a failed case. */
async function modelReady(): Promise<string | null> {
  if (keyName === undefined) return null;
  const key = process.env[keyName] ?? "";
  if (key === "") return `${keyName} isn't set: export it from a file first (never on the command line).`;
  const check = await tryModelKey(env, key);
  if (check === ModelKeyCheck.ok) return null;
  return check === ModelKeyCheck.refused ? `${model.MODEL_PROVIDER} refused ${keyName}: replace it, then run again.` : `${model.MODEL_PROVIDER} couldn't be reached or won't serve this key (${check}).`;
}

/** A written list, rendered as a photo a real model reads; its words also ride in the PNG for the practice model. */
async function photoOf(lines: readonly string[]): Promise<Uint8Array> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 560, height: 120 + lines.length * 48 } });
    const items = lines.map((l) => `<li>${l.replace(/[<>&]/g, "")}</li>`).join("");
    await page.setContent(
      `<body style="margin:0;background:#fbf8ee"><ul style="list-style:none;margin:40px 48px;padding:0;font:30px/48px 'Comic Sans MS','Segoe Print',cursive;color:#1d2a5c;background:repeating-linear-gradient(#fbf8ee 0 47px,#b9cbe3 47px 48px)">${items}</ul></body>`,
    );
    return withWords(await page.screenshot({ type: "png" }), lines.join("\n"));
  } finally {
    await browser.close();
  }
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

type Turn = { text: string; photo: boolean; tools: string; reply: string };
type Result = { c: Case; turns: Turn[]; failures: string[]; saved: string[] };

async function run(c: Case): Promise<Result> {
  await resetPractice(env);
  const ports = practicePorts({ frozen: true });
  if (c.at !== undefined) ports.clock.set(c.at, true);
  const rt = await createRuntime(env, ports);
  await launchJobs(rt);
  const turns: Turn[] = [];
  try {
    for (const [i, t] of c.turns.entries()) {
      // A minute between messages, so the conversation keeps its order.
      ports.clock.set(new Date(ports.clock.now().getTime() + 60_000), true);
      const dedupeKey = `eval:${c.id}:${i}`;
      const attachments = [];
      if (t.photo !== undefined) {
        rt.photos.hold(dedupeKey, { bytes: await photoOf(t.photo), mediaType: PhotoMediaType.png });
        attachments.push({ kind: AttachmentKind.image, mediaType: PhotoMediaType.png });
      }
      const a = await accept(rt, { household: env.HOUSEHOLD_ID, person: c.person, channel: Channel.app, text: t.text, attachments, dedupeKey, receivedAt: ports.clock.now().toISOString() });
      await waitForJob(a.jobId);
      const job = await rt.system("eval").jobs.job({ id: a.jobId });
      const reply = (await rt.system("eval").jobs.replyFor({ id: a.messageId }))?.text ?? "(no reply)";
      turns.push({ text: t.text, photo: t.photo !== undefined, tools: (job?.toolCalls ?? []).map((tc) => `${tc.tool}(${JSON.stringify(tc.input)})`).join(" + ") || "none", reply });
    }
    return { c, turns, ...(await grade(c, rt)) };
  } finally {
    await stopJobs();
    await rt.close();
  }
}

type Placed = { routine: string; startsAt: string };

/** What is wrong with one saved routine and its sessions this week, against what was expected of it. */
function checkRoutine(e: z.infer<typeof zExpectRoutine>, r: Routine, mine: readonly Placed[], dayOf: (iso: string) => Weekday): string[] {
  const failures: string[] = [];
  if (e.timesPerWeek !== undefined && r.timesPerWeek !== e.timesPerWeek) failures.push(`${r.title}: ${r.timesPerWeek} a week, expected ${e.timesPerWeek}`);
  if (e.minutes !== undefined && r.minutes !== e.minutes) failures.push(`${r.title}: ${r.minutes} min, expected ${e.minutes}`);
  const allowed = daysAllowed(r.conditions, r.days);
  for (const d of e.notOn ?? []) {
    if (allowed.includes(d)) failures.push(`${r.title}: may go on ${d}`);
    if (mine.some((s) => dayOf(s.startsAt) === d)) failures.push(`${r.title}: a session is on ${d}`);
  }
  if (e.sessions !== undefined && mine.length !== e.sessions) failures.push(`${r.title}: ${mine.length} sessions this week, expected ${e.sessions}`);
  return failures;
}

async function grade(c: Case, rt: Awaited<ReturnType<typeof createRuntime>>): Promise<{ failures: string[]; saved: string[] }> {
  const failures: string[] = [];
  const all = (await rt.system("eval").backlog.exportPerson({ person: c.person }))["routines"] ?? [];
  const saved = all.filter((r: Routine) => r.status === RoutineStatus.active);
  const today = localDate(rt.ports.clock.now(), rt.timeZone);
  const week = addLocalDays(today, -WeekdayOrder.indexOf(weekdayOf(today)));
  const sessions = (await rt.system("eval").backlog.routineSessions({ from: week, to: week })).flatMap((s) => (s.owner === c.person && s.startsAt !== null ? [{ routine: s.routine, startsAt: s.startsAt }] : []));
  const dayOf = (iso: string) => weekdayOf(localDate(new Date(iso), rt.timeZone));
  const matched = new Set<string>();
  for (const e of c.expect.routines) {
    const pattern = new RegExp(e.title, "i");
    const r = saved.find((s) => pattern.test(s.title) && !matched.has(s.id));
    if (r === undefined) failures.push(`no saved routine like "${e.title}"`);
    else {
      matched.add(r.id);
      failures.push(...checkRoutine(e, r, sessions.filter((s) => s.routine === r.id), dayOf));
    }
  }
  if (c.expect.onlyThese === true) failures.push(...saved.filter((s) => !matched.has(s.id)).map((r) => `unexpected routine saved: ${r.title}`));
  const max = c.expect.maxSessionsPerDay ?? Number.POSITIVE_INFINITY;
  for (const d of Object.values(Weekday)) {
    const n = sessions.filter((s) => dayOf(s.startsAt) === d).length;
    if (n > max) failures.push(`${n} sessions on ${d}, at most ${max} expected`);
  }
  const reminders = await checkReminders(c, rt);
  failures.push(...reminders.failures);
  const said = (r: Routine) => `${r.title} (${r.timesPerWeek}×${r.minutes} min${r.days.length > 0 ? `, ${r.days.join("/")}` : ""}${r.conditions.length > 0 ? `, ${r.conditions.join("/")}` : ""}; ${sessions.filter((s) => s.routine === r.id).length} placed)`;
  return { failures, saved: [...saved.map(said), ...reminders.saved] };
}

/** What is wrong with the reminders the person asked for, against what was expected of them. */
async function checkReminders(c: Case, rt: Awaited<ReturnType<typeof createRuntime>>): Promise<{ failures: string[]; saved: string[] }> {
  if (c.expect.reminders === undefined) return { failures: [], saved: [] };
  const failures: string[] = [];
  const all: Reminder[] = (await rt.system("eval").backlog.exportPerson({ person: c.person }))["reminders"] ?? [];
  const matched = new Set<string>();
  for (const e of c.expect.reminders) {
    const pattern = new RegExp(e.text, "i");
    const fits = (r: Reminder) => pattern.test(r.text) && (e.status === undefined || r.status === e.status) && !matched.has(r.id);
    const r = all.find((x) => fits(x) && (e.time === undefined || x.time === e.time)) ?? all.find(fits);
    if (r === undefined) {
      failures.push(`no reminder like "${e.text}"${e.status === undefined ? "" : ` (${e.status})`}`);
      continue;
    }
    matched.add(r.id);
    if (e.date !== undefined && r.date !== e.date) failures.push(`${r.text}: on ${r.date}, expected ${e.date}`);
    if (e.time !== undefined && r.time !== e.time) failures.push(`${r.text}: at ${r.time ?? "no time"}, expected ${e.time ?? "no time"}`);
    if (e.for !== undefined && [...r.for].sort().join(",") !== [...e.for].sort().join(",")) failures.push(`${r.text}: for ${r.for.join(" & ")}, expected ${e.for.join(" & ")}`);
  }
  if (c.expect.onlyTheseReminders === true) failures.push(...all.filter((r) => !matched.has(r.id)).map((r) => `unexpected reminder: ${r.text} (${r.date} ${r.time ?? "no time"}, ${r.status})`));
  return { failures, saved: all.map((r) => `reminder "${r.text}" ${r.date} ${r.time ?? "no time"} for ${r.for.join(" & ")} (${r.status})`) };
}

const results: Result[] = [];
let exitCode = 0;
try {
  const notReady = await modelReady();
  if (notReady !== null) {
    process.stderr.write(`pnpm eval can't run: ${notReady}\n`);
    exitCode = 2;
  } else {
    for (const c of cases) {
      const r = await run(c);
      results.push(r);
      process.stdout.write(`${r.failures.length === 0 ? "pass" : "FAIL"} [${c.set}] ${c.id}${r.failures.length === 0 ? "" : `: ${r.failures.join("; ")}`}\n`);
    }
    exitCode = results.every((r) => r.failures.length === 0) ? 0 : 1;
  }
} finally {
  await pg.stop();
}

if (results.length > 0) {
  const lines = [`# pnpm eval`, "", `Model: ${env.MODEL_PROVIDER} ${env.MODEL_ID}`, ""];
  for (const set of ["dev", "held-out"] as const) {
    const of = results.filter((r) => r.c.set === set);
    if (of.length > 0) lines.push(`- ${set}: ${of.filter((r) => r.failures.length === 0).length}/${of.length} passed`);
  }
  for (const r of results) {
    lines.push("", `## ${r.c.id} (${r.c.set}): ${r.failures.length === 0 ? "pass" : "**fail**"}`, "", r.c.source, "", "| # | Said | Tools called | Reply |", "|---|---|---|---|");
    for (const [i, t] of r.turns.entries()) lines.push(`| ${i + 1} | ${cell(`${t.photo ? "[photo] " : ""}${t.text}`)} | ${cell(t.tools)} | ${cell(t.reply)} |`);
    lines.push("", `Saved: ${r.saved.join("; ") || "nothing"}`);
    for (const f of r.failures) lines.push(`- ${f}`);
  }
  if (out !== undefined) writeFileSync(out, `${lines.join("\n")}\n`);
}
process.exitCode = exitCode;
