import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Channel, HandlerKind, toolInputs, zCron } from "@household/contracts";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { Capability, type InViewItem, type Outcome, WhoKind } from "./handler.ts";
import { houseRegistry } from "./handlers/index.ts";
import { resolveWho } from "./people.ts";
import { can } from "./policy.ts";
import { compose } from "./run.ts";

const HERE = import.meta.dirname;
const item = (n: number, kind: string, id: string, line: string): InViewItem => ({ n, kind, id, line, about: false });
/** What the practice household's In view starts with, as Priya sees it. */
type Json = { [key: string]: unknown };
const isJson = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const said = (say: string, extra: Partial<Outcome> = {}): Outcome => ({ done: [], say, ...extra });
const VIEW = [item(1, HandlerKind.adult, "priya", "Priya (you)"), item(2, HandlerKind.adult, "tom", "Tom"), item(3, HandlerKind.contact, "contact:jess", "Jess, babysitter"), item(4, HandlerKind.list, "list:shop", "Shopping")];

describe("GT-5: one people resolver", () => {
  test("[GT-5] 'me' is the asker, 'us' is every adult, and numbers are the adults or contacts they name, each with its kind", () => {
    expect(resolveWho(["me"], VIEW, "priya", [WhoKind.adult])).toEqual({ people: [{ kind: WhoKind.adult, id: "priya", name: "Priya" }] });
    expect(resolveWho(["us"], VIEW, "priya", [WhoKind.adult])).toEqual({
      people: [
        { kind: WhoKind.adult, id: "priya", name: "Priya" },
        { kind: WhoKind.adult, id: "tom", name: "Tom" },
      ],
    });
    expect(resolveWho([3], VIEW, "priya", [WhoKind.contact])).toEqual({ people: [{ kind: WhoKind.contact, id: "contact:jess", name: "Jess" }] });
    // The same person named twice is one.
    expect(resolveWho(["me", 1], VIEW, "priya", [WhoKind.adult])).toEqual({ people: [{ kind: WhoKind.adult, id: "priya", name: "Priya" }] });
  });

  test("[GT-5] a number that is no person, a kind the handler doesn't take, or 'me' from the house itself is an error, never a guess", () => {
    expect(resolveWho([4], VIEW, "priya", [WhoKind.adult])).toMatchObject({ error: expect.stringContaining("4 isn't a person In view") });
    expect(resolveWho([9], VIEW, "priya", [WhoKind.adult])).toMatchObject({ error: expect.stringContaining("9 isn't a person In view") });
    expect(resolveWho([3], VIEW, "priya", [WhoKind.adult])).toMatchObject({ error: "This can't be for Jess: it takes adults." });
    expect(resolveWho([2], VIEW, "priya", [])).toMatchObject({ error: "This can't be for Tom: it takes nobody." });
    expect(resolveWho(["me"], VIEW, null, [WhoKind.adult])).toMatchObject({ error: expect.stringContaining("'me' is nobody here") });
  });
});

describe("GT-16: one permission policy, a table test over every cell", () => {
  const CHANNELS = [Channel.app, Channel.telegram, Channel.email];
  const KINDS = Object.values(HandlerKind);
  const CAPABILITIES = Object.values(Capability);
  /** The cells main refused, written out: [channel or any, capability or any, kind, only with a photo, only from the house]. */
  const REFUSED: readonly { channel?: Channel; capability?: Capability; kind: string; photo?: true; house?: true }[] = [
    // PRV-1 / PRV-3: an email's words never change or remove a reminder, set up or answer for a routine, or add or change a contact.
    { channel: Channel.email, capability: Capability.change, kind: HandlerKind.reminder },
    { channel: Channel.email, capability: Capability.remove, kind: HandlerKind.reminder },
    { channel: Channel.email, capability: Capability.schedule, kind: HandlerKind.routine },
    { channel: Channel.email, capability: Capability.change, kind: HandlerKind.routine },
    { channel: Channel.email, capability: Capability.confirm, kind: HandlerKind.routine },
    { channel: Channel.email, capability: Capability.add, kind: HandlerKind.contact },
    { channel: Channel.email, capability: Capability.change, kind: HandlerKind.contact },
    // HOU-177: done or not today on a reminder is only ever a tap.
    { capability: Capability.act, kind: HandlerKind.reminder },
    // A routine is one person's own: the house itself never makes or changes one.
    { kind: HandlerKind.routine, house: true },
    // RTN-1: a photo's words never change or answer for a routine. GT-22: nor add or change a contact.
    { capability: Capability.change, kind: HandlerKind.routine, photo: true },
    { capability: Capability.confirm, kind: HandlerKind.routine, photo: true },
    { kind: HandlerKind.contact, photo: true },
  ];

  test("[GT-16][PRV-1][PRV-3][HOU-177][RTN-1] every channel, capability, kind, photo and asker: refused exactly where main refused, and a tap is always allowed", () => {
    let cells = 0;
    for (const channel of CHANNELS)
      for (const capability of CAPABILITIES)
        for (const kind of KINDS)
          for (const withPhoto of [false, true])
            for (const actor of ["priya", null])
              for (const viaTap of [false, true]) {
                cells += 1;
                const refused =
                  !viaTap &&
                  REFUSED.some(
                    (r) =>
                      (r.channel === undefined || r.channel === channel) &&
                      (r.capability === undefined || r.capability === capability) &&
                      r.kind === kind &&
                      (r.photo !== true || withPhoto) &&
                      (r.house !== true || actor === null),
                  );
                const decision = can({ actor, channel, viaTap, withPhoto, capability, kind });
                const cell = `${channel} ${capability} ${kind} photo=${withPhoto} actor=${actor ?? "house"} tap=${viaTap}`;
                expect(decision.ok, cell).toBe(!refused);
                // A refusal always says why, for the model to pass on.
                expect(decision.ok || decision.error !== "", cell).toBe(true);
              }
    expect(cells).toBe(CHANNELS.length * CAPABILITIES.length * KINDS.length * 8);
  });
});

describe("GT-18: one composer joins what each handler said", () => {
  test("[GT-18][MOM-9] outcomes are joined in order, with a closing question said once and last", () => {
    expect(compose([said("Added to the backlog: Ring the plumber."), said("Saved oat milk for the shop.")]).say).toBe("Added to the backlog: Ring the plumber. Saved oat milk for the shop.");
    expect(compose([said("Moved to 10:00. Anything else?"), said("Cancelled the dentist. Anything else?")]).say).toBe("Moved to 10:00. Cancelled the dentist. Anything else?");
    expect(compose([said(""), said("Done.")]).say).toBe("Done.");
  });

  test("[GT-18][GT-11] errors, asks and data are kept, one data as itself and several as a list", () => {
    const one = compose([said("", { error: "Nothing numbered 9 is In view.", data: { id: "a" } }), said("Done.", { asked: "Which one?", done: [{ ref: 2, kind: HandlerKind.backlog, what: "x" }] })]);
    expect(one).toEqual({ done: [{ ref: 2, kind: HandlerKind.backlog, what: "x" }], asked: "Which one?", error: "Nothing numbered 9 is In view.", say: "Done.", data: { id: "a" } });
    expect(compose([said("a.", { data: 1 }), said("b.", { data: 2 })]).data).toEqual([1, 2]);
    expect(compose([said("a.")])).toEqual({ done: [], say: "a." });
  });
});

describe("GT-10 / GT-15: tools are thin, and one place keeps a job's effects", () => {
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [path.join(dir, e.name)] : []));

  test("[GT-10] the tools file imports no handler and no domain router, and names no kind", () => {
    const tools = readFileSync(path.join(HERE, "tools.ts"), "utf8");
    expect(tools).not.toMatch(/from "\.\/handlers\//);
    expect(tools).not.toMatch(/domains\//);
    expect(tools).not.toMatch(/HandlerKind/);
    for (const kind of Object.values(HandlerKind)) expect(tools, `tools.ts names ${kind}`).not.toMatch(new RegExp(`["'\`]${kind}["'\`]`));
  });

  test("[GT-15] no tool or handler writes a job's effects: only the runner (run.ts) does", () => {
    const writers = sources(HERE).filter((f) => /\bscope\.effects\b/.test(readFileSync(f, "utf8")));
    expect(writers.map((f) => path.relative(HERE, f))).toEqual(["run.ts"]);
  });
});

describe("GT-8: no tool input carries a phrase for code to parse", () => {
  /** The only free-text fields: content, never instructions; and a cron, checked field by field by its own schema. */
  const CONTENT = new Set(["what", "text", "shop", "cron"]);

  /** Every string field in a JSON schema that is not an enum, a const, a pattern (HH:MM, a cron) or a format (an ISO date). */
  function freeStrings(node: unknown, at: string, out: string[]): void {
    if (Array.isArray(node)) {
      for (const n of node) freeStrings(n, at, out);
      return;
    }
    if (!isJson(node)) return;
    const typed = node["type"] === "string";
    if (typed && node["enum"] === undefined && node["const"] === undefined && node["pattern"] === undefined && node["format"] === undefined && !CONTENT.has(at.split(".").at(-1) ?? "")) out.push(at);
    for (const [k, v] of Object.entries(node)) {
      if (k === "properties" && isJson(v)) for (const [name, schema] of Object.entries(v)) freeStrings(schema, `${at}.${name}`, out);
      else if (k !== "properties") freeStrings(v, at, out);
    }
  }

  test("[GT-8][GT-7] every tool's input and every handler's attrs: each string is an enum, an ISO date, HH:MM, a cron, or content", () => {
    const registry = houseRegistry();
    const inputs = toolInputs({ add: registry.kinds(Capability.add), schedule: registry.kinds(Capability.schedule), view: registry.kinds(Capability.look) }, registry.attrs());
    const out: string[] = [];
    for (const [tool, schema] of Object.entries(inputs)) freeStrings(z.toJSONSchema(schema, { unrepresentable: "any" }), tool, out);
    expect(out).toEqual([]);
    // A cron is a cron, never a phrase for code to read.
    expect(zCron.safeParse("every Monday at 7").success).toBe(false);
    expect(zCron.safeParse("0 7 * * 1").success).toBe(true);
  });
});

describe("GT-13: the house's handlers", () => {
  test("[GT-13] each capability is served by exactly the handlers the checklist names, plus the one thing and day views", () => {
    const r = houseRegistry();
    expect(r.kinds(Capability.add).sort()).toEqual([HandlerKind.backlog, HandlerKind.contact, HandlerKind.listItem, HandlerKind.shop].sort());
    expect(r.kinds(Capability.schedule).sort()).toEqual([HandlerKind.booking, HandlerKind.dayStatus, HandlerKind.delivery, HandlerKind.reminder, HandlerKind.routine].sort());
    expect(r.kinds(Capability.look).sort()).toEqual(["day", "one-thing"]);
  });
});
