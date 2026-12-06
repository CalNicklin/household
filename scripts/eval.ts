import { readFileSync, writeFileSync } from "node:fs";
import { AttachmentKind, Channel, ModelKeyCheck, PhotoMediaType, type Reminder, type Routine, RoutineStatus, TimerKind, Weekday, WeekdayOrder, zActionKind, zBacklogTag, zContactRole, zIsoDateTime, zLocalDate, zLocalTime, zModeKind, zReminderStatus, zWeekday } from "@household/contracts";
import { chromium } from "playwright";
import { z } from "zod";
import { practicePorts } from "../practice/fakes.ts";
import { withWords } from "../practice/photo.ts";
import { resetPractice } from "../practice/seed.ts";
import { tryModelKey } from "../server/agent/model.ts";
import { accept, acceptTimer } from "../server/coordinator/accept.ts";
import { loadEnv } from "../server/env.ts";
import { launchJobs, stopJobs, waitForJob } from "../server/jobs/launch.ts";
import { looksLikeOrder } from "../server/rules/orders.ts";
import { daysAllowed } from "../server/rules/routine.ts";
import { createRuntime } from "../server/runtime.ts";
import { ensurePostgres } from "../server/testing/postgres.ts";
import { addLocalDays, atLocal, localDate, weekdayOf } from "../server/time.ts";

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
  /** GT-14: the cron it repeats on; null for a one-off. */
  cron: z.string().nullable().optional(),
});
/**
 * GT-27: what else the house should hold at the end, for every other handler. Patterns are matched
 * case-insensitively; days are the house's local days.
 */
const zExpectHouse = z.object({
  /** CAP-1/2/3: backlog items, with tags they must include and (HOU-178) the moment they're needed by, or null for none. */
  backlog: z.array(z.object({ text: z.string(), tags: z.array(zBacklogTag).optional(), neededBy: zIsoDateTime.nullable().optional() })).optional(),
  /** AUT-1: shopping requests, by item. */
  shop: z.array(z.string()).optional(),
  /** CAP-6: items on a named list. */
  listItems: z.array(z.object({ list: z.string(), text: z.string() })).optional(),
  /** MOM-4: a day status on each day from..to, and none on these days. */
  modes: z.array(z.object({ mode: zModeKind, from: zLocalDate, to: zLocalDate })).optional(),
  noModeOn: z.array(zLocalDate).optional(),
  /** GT-20..22: contacts, with their role and free days. */
  contacts: z.array(z.object({ name: z.string(), role: zContactRole.optional(), freeDays: z.array(zWeekday).optional() })).optional(),
  /** PRO-1: a sitter booked for a day. */
  bookings: z.array(z.object({ contact: z.string(), date: zLocalDate })).optional(),
  /** CAP-9: an arrival from an order email. */
  arrivals: z.array(z.object({ shop: z.string(), date: zLocalDate, needsSomeoneIn: z.boolean().optional() })).optional(),
  /** MOM-6: a thing on the screen handed to another adult (`title` a pattern, `to` their id). */
  handOvers: z.array(z.object({ title: z.string(), to: z.string() })).optional(),
  /** MOM-7: a response to the thing a turn was `about` (the same pattern), e.g. snooze for "move this to tomorrow". */
  responses: z.array(z.object({ about: z.string(), action: zActionKind })).optional(),
  /** MOM-9: no reply in the conversation is longer than this many sentences. */
  maxReplySentences: z.number().int().positive().optional(),
  /** Nothing new kept anywhere: no backlog item, reminder, shop request, list item, mode, contact, booking, arrival or hand-over. */
  nothingKept: z.boolean().optional(),
  /** The last reply, as a pattern: an ask names who or what it asks about. */
  lastReply: z.string().optional(),
});
const zCase = z.object({
  id: z.string(),
  set: z.enum(["dev", "held-out"]),
  source: z.string(),
  /** FB-3: the verification lines whose part that starts from someone's words this case proves. */
  lines: z.array(z.string().regex(/^[A-Z]+-\d+$/)).default([]),
  person: z.string(),
  /** When the conversation starts (an ISO time); the practice household's start when left out. */
  at: zIsoDateTime.optional(),
  /** A message, or (CAP-9) an email whose subject and text the house reads as an order. */
  /** `about` (MOM-7, CH-8) is a pattern for the thing on today's screen the message is about, as a tap on it would send. */
  turns: z.array(z.object({ text: z.string(), photo: z.array(z.string()).optional(), email: z.object({ from: z.string(), subject: z.string() }).optional(), about: z.string().optional() })).min(1),
  expect: z.object({
    routines: z.array(zExpectRoutine).default([]),
    onlyThese: z.boolean().optional(),
    maxSessionsPerDay: z.number().int().optional(),
    reminders: z.array(zExpectReminder).optional(),
    /** No reminder asked for in the conversation other than those expected. */
    onlyTheseReminders: z.boolean().optional(),
    house: zExpectHouse.optional(),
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
const cases = ["routines", "reminders", "house"]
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
  /** Each `about` pattern and the ref on today's screen it named. */
  const abouts = new Map<string, string>();
  try {
    // A message about a thing on the screen needs today's plan, as the screen would have it.
    if (c.turns.some((t) => t.about !== undefined)) await waitForJob((await acceptTimer(rt, TimerKind.morningPlan, ports.clock.now())).jobId);
    const before = await kept(rt);
    for (const [i, t] of c.turns.entries()) {
      // A minute between messages, so the conversation keeps its order.
      ports.clock.set(new Date(ports.clock.now().getTime() + 60_000), true);
      const dedupeKey = `eval:${c.id}:${i}`;
      const attachments = [];
      if (t.about !== undefined) {
        const ref = await onScreen(rt, t.about);
        abouts.set(t.about, ref);
        attachments.push({ kind: AttachmentKind.ref, ref });
      }
      if (t.photo !== undefined) {
        rt.photos.hold(dedupeKey, { bytes: await photoOf(t.photo), mediaType: PhotoMediaType.png });
        attachments.push({ kind: AttachmentKind.image, mediaType: PhotoMediaType.png });
      }
      if (t.email !== undefined && !looksLikeOrder(t.email.subject, t.text)) throw new Error(`${c.id}: the email in turn ${i + 1} doesn't look like an order, so the house would never read it`);
      if (t.email !== undefined) attachments.push({ kind: AttachmentKind.email, orderLike: true });
      const text = t.email === undefined ? t.text : `From: ${t.email.from} | Subject: ${t.email.subject} | ${t.text}`;
      const channel = t.email === undefined ? Channel.app : Channel.email;
      const a = await accept(rt, { household: env.HOUSEHOLD_ID, person: c.person, channel, text, attachments, dedupeKey, receivedAt: ports.clock.now().toISOString() });
      await waitForJob(a.jobId);
      const job = await rt.system("eval").jobs.job({ id: a.jobId });
      const reply = (await rt.system("eval").jobs.replyFor({ id: a.messageId }))?.text ?? "(no reply)";
      turns.push({ text: t.text, photo: t.photo !== undefined, tools: (job?.toolCalls ?? []).map((tc) => `${tc.tool}(${JSON.stringify(tc.input)})`).join(" + ") || "none", reply });
    }
    const graded = await grade(c, rt);
    const house = await checkHouse(c, rt, before, turns.map((t) => t.reply), abouts);
    return { c, turns, failures: [...graded.failures, ...house.failures], saved: [...graded.saved, ...house.saved] };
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
    if (e.cron !== undefined && r.cron !== e.cron) failures.push(`${r.text}: repeats on ${r.cron ?? "nothing"}, expected ${e.cron ?? "a one-off"}`);
  }
  if (c.expect.onlyTheseReminders === true) failures.push(...all.filter((r) => !matched.has(r.id)).map((r) => `unexpected reminder: ${r.text} (${r.date} ${r.time ?? "no time"}, ${r.status})`));
  return { failures, saved: all.map((r) => `reminder "${r.text}" ${r.date} ${r.time ?? "no time"} for ${r.for.join(" & ")} (${r.status})`) };
}

type Runtime = Awaited<ReturnType<typeof createRuntime>>;
const like = (pattern: string, text: string) => new RegExp(pattern, "i").test(text);

/** The ref of the first thing on today's screen whose title matches, as a tap on it would send. */
async function onScreen(rt: Runtime, pattern: string): Promise<string> {
  const plan = await rt.system("eval").plans.latest({ date: localDate(rt.ports.clock.now(), rt.timeZone) });
  const things = (plan?.blocks ?? []).flatMap((b) => ("ref" in b && "title" in b ? [{ ref: b.ref, title: b.title }] : []));
  const thing = things.find((x) => like(pattern, x.title));
  if (thing === undefined) throw new Error(`nothing on today's screen like "${pattern}": ${things.map((x) => x.title).join("; ")}`);
  return thing.ref;
}
/** MOM-9: sentences in a reply, by their ending stops. */
const sentences = (s: string) => s.split(/(?<=[.!?])\s+/).filter((x) => x.trim() !== "").length;
type House = Awaited<ReturnType<typeof kept>>;
/** Everything the house keeps that a message can add, to grade against and to see what was new. */
async function kept(rt: Runtime) {
  const sys = rt.system("eval");
  const year = { from: "2026-01-01T00:00:00.000Z", to: "2028-01-01T00:00:00.000Z" };
  return {
    backlog: await sys.backlog.list(),
    reminders: await sys.backlog.reminders({ from: "2026-01-01", to: "2027-12-31" }),
    shop: await sys.shopping.recent(),
    listItems: (await sys.lists.list()).flatMap((l) => l.items.map((i) => ({ list: l.name, text: i.text, id: i.id }))),
    modes: await sys.household.modesBetween(year),
    contacts: await sys.household.contacts(),
    bookings: await sys.household.bookings(),
    arrivals: await sys.parcels.all(),
    handOvers: await sys.plans.handOvers(),
  };
}

/** GT-27: what is wrong with what the house holds at the end, against the case's `house` expectations. */
async function checkHouse(c: Case, rt: Runtime, before: House, replies: readonly string[], abouts: ReadonlyMap<string, string>): Promise<{ failures: string[]; saved: string[] }> {
  const e = c.expect.house;
  if (e === undefined) return { failures: [], saved: [] };
  const now = await kept(rt);
  const failures: string[] = [];
  for (const b of e.backlog ?? []) {
    const item = now.backlog.find((i) => like(b.text, i.text));
    if (item === undefined) failures.push(`no backlog item like "${b.text}"`);
    else {
      for (const t of b.tags ?? []) if (!item.tags.includes(t)) failures.push(`${item.text}: tagged ${item.tags.join(", ") || "nothing"}, expected ${t} among them`);
      if (b.neededBy !== undefined && item.neededBy !== (b.neededBy === null ? null : new Date(b.neededBy).toISOString())) failures.push(`${item.text}: needed by ${item.neededBy ?? "no deadline"}, expected ${b.neededBy ?? "no deadline"}`);
    }
  }
  for (const s of e.shop ?? []) if (!now.shop.some((r) => like(s, r.item))) failures.push(`no shopping request like "${s}"`);
  for (const l of e.listItems ?? []) if (!now.listItems.some((i) => like(l.list, i.list) && like(l.text, i.text))) failures.push(`nothing like "${l.text}" on the ${l.list} list`);
  const lateOn = (d: string) => atLocal(d, 23, 0, rt.timeZone).getTime();
  const modeOn = (d: string) => now.modes.filter((m) => new Date(m.startsAt).getTime() <= lateOn(d) && new Date(m.endsAt).getTime() > lateOn(d));
  for (const m of e.modes ?? []) {
    for (let d = m.from; d <= m.to; d = addLocalDays(d, 1)) if (!modeOn(d).some((x) => x.mode === m.mode)) failures.push(`no ${m.mode} day on ${d}`);
  }
  for (const d of e.noModeOn ?? []) for (const m of modeOn(d)) failures.push(`${m.mode} day still on ${d}`);
  for (const k of e.contacts ?? []) {
    const contact = now.contacts.find((x) => like(`^${k.name}$`, x.name));
    if (contact === undefined) failures.push(`no contact called ${k.name}`);
    else {
      if (k.role !== undefined && contact.role !== k.role) failures.push(`${contact.name}: ${contact.role}, expected ${k.role}`);
      const free = contact.role === "sitter" ? [...contact.metadata.freeDays].sort().join(",") : "";
      if (k.freeDays !== undefined && free !== [...k.freeDays].sort().join(",")) failures.push(`${contact.name}: free ${free || "no days"}, expected ${k.freeDays.join(",")}`);
    }
  }
  for (const b of e.bookings ?? []) if (!now.bookings.some((x) => like(`^${b.contact}$`, x.contact) && x.date === b.date)) failures.push(`${b.contact} isn't booked for ${b.date}`);
  for (const a of e.arrivals ?? []) {
    const arrival = now.arrivals.find((x) => like(a.shop, x.shop) && x.expectedDate === a.date);
    if (arrival === undefined) failures.push(`no arrival from ${a.shop} on ${a.date}`);
    else if (a.needsSomeoneIn !== undefined && arrival.needsSomeoneIn !== a.needsSomeoneIn) failures.push(`${arrival.shop}: someone in ${String(arrival.needsSomeoneIn)}, expected ${String(a.needsSomeoneIn)}`);
  }
  for (const h of e.handOvers ?? []) if (!now.handOvers.some((x) => like(h.title, x.title) && x.to === h.to)) failures.push(`nothing like "${h.title}" handed to ${h.to}`);
  for (const r of e.responses ?? []) {
    const ref = abouts.get(r.about);
    const given = ref === undefined ? [] : await rt.system("eval").plans.responsesForRef({ ref });
    if (!given.some((x) => x.action === r.action)) failures.push(`no ${r.action} on "${r.about}"${given.length === 0 ? "" : ` (only ${given.map((x) => x.action).join(", ")})`}`);
  }
  if (e.maxReplySentences !== undefined) for (const reply of replies) if (sentences(reply) > e.maxReplySentences) failures.push(`a reply of ${sentences(reply)} sentences, at most ${e.maxReplySentences} expected: ${reply}`);
  const reply = replies.at(-1) ?? "";
  const added = Object.entries(now).flatMap(([k, list]) => {
    const was = Object.entries(before).find(([b]) => b === k)?.[1].length ?? 0;
    return list.length > was ? [`${list.length - was} new in ${k}`] : [];
  });
  if (e.nothingKept === true) failures.push(...added.map((a) => `kept something: ${a}`));
  if (e.lastReply !== undefined && !like(e.lastReply, reply)) failures.push(`the last reply doesn't match /${e.lastReply}/i`);
  return { failures, saved: added };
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
    lines.push("", `## ${r.c.id} (${r.c.set}): ${r.failures.length === 0 ? "pass" : "**fail**"}`, "", r.c.lines.length === 0 ? r.c.source : `${r.c.source} Proves: ${r.c.lines.join(", ")}.`, "", "| # | Said | Tools called | Reply |", "|---|---|---|---|");
    for (const [i, t] of r.turns.entries()) lines.push(`| ${i + 1} | ${cell(`${t.photo ? "[photo] " : ""}${t.text}`)} | ${cell(t.tools)} | ${cell(t.reply)} |`);
    lines.push("", `Saved: ${r.saved.join("; ") || "nothing"}`);
    for (const f of r.failures) lines.push(`- ${f}`);
  }
  if (out !== undefined) writeFileSync(out, `${lines.join("\n")}\n`);
}
process.exitCode = exitCode;
