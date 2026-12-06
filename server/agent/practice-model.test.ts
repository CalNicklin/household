import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { practiceModel, setsModeAhead } from "./practice-model.ts";

const zInput = z.object({ kind: z.string().optional(), view: z.string().optional(), refs: z.array(z.number()).optional(), ref: z.number().optional(), changes: z.array(z.object({ ref: z.number() }).loose()).optional() }).loose();
const zPhrases = z.object({ inView: z.array(z.string()), phrases: z.array(z.object({ text: z.string(), expect: z.array(z.array(z.string())), ahead: z.boolean().optional() })) });
const { inView, phrases } = zPhrases.parse(JSON.parse(readFileSync(new URL("../../practice/phrases/routing.json", import.meta.url), "utf8")));

/** The kind of each In view number, by its section, as the house lists them (GT-4). */
const SECTION_KINDS: Record<string, string> = { People: "adult", Contacts: "contact", Reminders: "reminder", Lists: "list" };
const kinds = new Map<number, string>();
let section = "";
for (const line of inView) {
  section = /^\[(.+)\]$/.exec(line)?.[1] ?? section;
  const n = /^(\d+)\. /.exec(line)?.[1];
  if (n !== undefined) kinds.set(Number(n), SECTION_KINDS[section] ?? section);
}

type Input = z.infer<typeof zInput>;

/** GT-19: a call as tool:kind: its own kind, its view, or the kind of the thing its number names In view. */
function kindOf(tool: string, input: Input): string {
  const ref = input.kind ?? input.view ?? kinds.get(input.changes?.[0]?.ref ?? input.refs?.[0] ?? input.ref ?? 0) ?? "?";
  return `${tool}:${ref}`;
}

/** The tools the practice model calls for one message, as the agent would prompt it. */
async function toolsFor(text: string): Promise<{ tools: string[]; inputs: Input[]; say: string }> {
  const prompt = `Person: Priya\nChannel: app\nTime: Monday 2 November (2026-11-02), 07:00\nIn view:\n${inView.join("\n")}\nMessage: ${text}`;
  const result = await practiceModel("practice-1").doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: prompt }] }] });
  const calls = result.content.flatMap((c) => (c.type === "tool-call" ? [c] : []));
  const say = result.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("");
  const inputs: Input[] = calls.map((c) => zInput.parse(JSON.parse(c.input)));
  return { tools: calls.map((c, i) => kindOf(c.toolName, inputs[i] ?? {})), inputs, say };
}

describe("HOU-148 / GT-26: the practice model routes the household's phrases to the seven tools the way a person would expect", () => {
  test.each(phrases)("[CAP-1][AUT-1][MOM-2] $text", async ({ text, expect: acceptable }) => {
    const { tools } = await toolsFor(text);
    expect(acceptable.map((a) => a.join("+"))).toContain(tools.join("+"));
  });

  test.each(phrases.flatMap((p) => (p.ahead === undefined ? [] : [{ text: p.text, ahead: p.ahead }])))("[MOM-4] set ahead or from now (HOU-156): $text", async ({ text, ahead }) => {
    const { inputs } = await toolsFor(text);
    expect(setsModeAhead(inputs.map((input) => ({ tool: "schedule", input })))).toBe(ahead);
  });

  test("[CAP-10][GT-2] a reminder keeps its words: only a real time is taken out of them, into when's typed fields (HOU-172)", async () => {
    expect((await toolsFor("remind me to put the bins in a bag")).inputs[0]).toEqual({ kind: "reminder", what: "Put the bins in a bag", who: ["me"], when: {} });
    expect((await toolsFor("remind us to discuss Wise Owls tonight")).inputs[0]).toEqual({ kind: "reminder", what: "Discuss Wise Owls", who: ["us"], when: { on: "today", part: "tonight" } });
    expect((await toolsFor("remind Tom at 8 to put the bins out")).inputs[0]).toEqual({ kind: "reminder", what: "Put the bins out", who: [2], when: { at: { hour: 8 } } });
    expect((await toolsFor("remind me to call Mum in an hour")).inputs[0]).toEqual({ kind: "reminder", what: "Call Mum", who: ["me"], when: { inMinutes: 60 } });
  });

  test("[GT-14] a reminder that repeats is a cron, and nothing else in when", async () => {
    expect((await toolsFor("remind me every Monday at 7 to put the bins out")).inputs[0]).toEqual({ kind: "reminder", what: "Put the bins out", who: ["me"], when: { cron: "0 7 * * 1" } });
    expect((await toolsFor("remind us every weekday at 7:30pm to pack the bags")).inputs[0]).toMatchObject({ when: { cron: "30 19 * * 1-5" } });
  });

  test("[CAP-10][GT-5] a day that can't be settled, or someone who isn't here, is asked about, never guessed", async () => {
    expect(await toolsFor("remind me on Tuesday 4 November to ring school")).toMatchObject({ tools: [], say: 'Which day do you mean? I couldn\'t tell from "on Tuesday 4 November".' });
    expect(await toolsFor("remind Chloe to ring school")).toMatchObject({ tools: [], say: 'Who should I remind? I can remind Priya or Tom, or "us" for everyone.' });
  });

  test("[CAP-10] setting a new reminder never changes one already set; a change names the reminder by its In view number (HOU-174)", async () => {
    for (const text of ["make a reminder to call the plumber tomorrow", "set a new reminder for the bins"]) expect((await toolsFor(text)).tools, text).not.toContain("change:reminder");
    expect((await toolsFor("make the BoyBoy reminder 7:30")).inputs[0]).toEqual({ changes: [{ ref: 5, when: { at: { hour: 7, minute: 30 } } }] });
    expect((await toolsFor("cancel the dentist reminder")).inputs[0]).toEqual({ refs: [4] });
    expect(await toolsFor("cancel the swimming reminder")).toMatchObject({ tools: [], say: expect.stringContaining("I couldn't tell which reminder you mean.") });
  });

  test("[MOM-4] a span set ahead names its first and last day (HOU-156)", async () => {
    expect((await toolsFor("we're away from Saturday until Monday")).inputs[0]).toEqual({ kind: "day-status", when: { on: "2026-11-07", until: "2026-11-09" }, attrs: { status: "away" } });
    expect((await toolsFor("keep the slow day going until tomorrow")).inputs[0]).toEqual({ kind: "day-status", when: { until: "tomorrow" }, attrs: { status: "slow" } });
  });

  test("[GT-22] a contact is added with a role and its free days, and changed by its In view number", async () => {
    expect((await toolsFor("Hannah's a babysitter, she's free Tuesdays")).inputs[0]).toEqual({ kind: "contact", items: [{ text: "Hannah", attrs: { role: "sitter", freeDays: ["tue"] } }] });
    expect((await toolsFor("Jess is free Fridays now")).inputs[0]).toEqual({ changes: [{ ref: 3, attrs: { freeDays: ["fri"] } }] });
    expect((await toolsFor("Jess is doing Thursday")).inputs[0]).toEqual({ kind: "booking", who: [3], when: { on: "2026-11-05" } });
  });

  test("[CAP-1] Cal's printer sentence is one backlog item of the whole sentence, never split into shop items", async () => {
    const { tools, inputs } = await toolsFor("get the canon printer working and connected to laptop so we can print loads of photos up to A3");
    expect(tools).toEqual(["add:backlog"]);
    expect(inputs[0]).toMatchObject({ items: [{ text: "Get the canon printer working and connected to laptop so we can print loads of photos up to A3" }] });
  });

  test.each(["grab a loaf of bread", "get a pint of milk", "buy a dozen eggs"])("[AUT-1] groceries after an article are still shopping: %s", async (text) => {
    expect((await toolsFor(text)).tools).toEqual(["add:shop"]);
  });

  test.each(["get the car MOT booked", "buy a birthday present for Jess", "get the boiler looked at", "get the bins out"])("[CAP-1] a named thing after the verb is a job: %s", async (text) => {
    expect((await toolsFor(text)).tools).toEqual(["add:backlog"]);
  });

  test("[AUT-1] 'need new potatoes' is shopping", async () => {
    expect(await toolsFor("need new potatoes")).toMatchObject({ tools: ["add:shop"], inputs: [{ items: [{ text: "new potatoes" }] }] });
  });

  test("[CAP-1] 'prioritise the boiler service' is a job to add, not a question", async () => {
    expect((await toolsFor("prioritise the boiler service")).tools).toEqual(["add:backlog"]);
  });

  test("[AUT-1] groceries in one sentence are still separate shop items", async () => {
    expect(await toolsFor("we're out of oat milk and bread")).toMatchObject({ tools: ["add:shop"], inputs: [{ items: [{ text: "oat milk" }, { text: "bread" }] }] });
  });

  test("[CAP-6] a list named by the person is added to by its In view number; one that isn't there is asked about", async () => {
    expect((await toolsFor("add batteries to the shopping list")).inputs[0]).toEqual({ kind: "list-item", to: 6, items: [{ text: "batteries" }] });
    expect(await toolsFor("add glue to the craft list")).toMatchObject({ tools: [], say: "There's no craft list. You can start one on the Lists screen." });
  });
});
