import type { Done } from "@household/contracts";
import type { Effect } from "./effects.ts";
import type { Capability, Outcome } from "./handler.ts";
import { can } from "./policy.ts";
import type { JobScope } from "./scope.ts";

/**
 * GT-10 / GT-15: how a tool runs one handler. It asks the policy, runs the handler, keeps the call on the
 * job's record with its kind (GT-19), and keeps what the handler left for the job to do (its effects).
 * The only place a job's effects are added to; nothing applies them here.
 */
export async function runHandler(scope: JobScope, tool: Capability, kind: string, input: unknown, call: () => Promise<Outcome>): Promise<Outcome> {
  const decision = can({ actor: scope.person, channel: scope.channel, viaTap: false, withPhoto: scope.withPhoto, capability: tool, kind });
  const outcome: Outcome = decision.ok ? await call() : { done: [], error: decision.error, say: decision.say };
  const { effects = [], ...output } = outcome;
  scope.effects.push(...effects);
  scope.toolCalls.push({ tool, kind, input, output });
  return outcome;
}

/**
 * GT-15 / CH-8: a person's tap on a card's own button: it runs with no model and no policy (a tap is
 * always the person's own), and is kept on the job's record as the tool "tap", with its kind (GT-19).
 */
export async function runTap(scope: JobScope, kind: string, input: { ref: string; action: string; value: string | null }, call: () => Promise<Tapped>): Promise<string> {
  const { say, effects, output = {} } = await call();
  scope.effects.push(...effects);
  scope.toolCalls.push({ tool: TAP, kind, input, output: { ...output, say } });
  return say;
}

/** What a tap did: its words, its effects, and anything else for the job's record (a pencil's gaps). */
export type Tapped = { say: string; effects: Effect[]; output?: Record<string, unknown> };

/** GT-15: a job's own effect that no handler returned (what the person said, to remember). */
export function keep(scope: JobScope, effects: readonly Effect[]): void {
  scope.effects.push(...effects);
}

/** The job record's name for a tap (GT-19), read back by the chat history (HOU-179). */
export const TAP = "tap";

/** GT-11: what one tool call returns to the model. */
export type ToolResult = { done: Done[]; asked?: string; error?: string; say: string; data?: unknown };

/**
 * GT-18: one tool call's outcomes as one result. Each handler worded its own; they are joined in order,
 * with a closing question said once, last (MOM-9: the question is never cut from the reply).
 */
export function compose(outcomes: readonly Outcome[]): ToolResult {
  const says = outcomes.map((o) => o.say.trim()).filter((s) => s !== "");
  // The closing question, said once: taken off any earlier outcome that ends the same way.
  const ending = /[^.!?]*\?$/.exec(says.at(-1) ?? "")?.[0].trim() ?? "";
  const say = says
    .map((s, i) => (i < says.length - 1 && ending !== "" ? s.replace(ending, "").trim() : s))
    .filter((s) => s !== "")
    .join(" ");
  const errors = outcomes.flatMap((o) => (o.error === undefined ? [] : [o.error]));
  const asked = outcomes.flatMap((o) => (o.asked === undefined ? [] : [o.asked]));
  const data = outcomes.flatMap((o) => (o.data === undefined ? [] : [o.data]));
  return {
    done: outcomes.flatMap((o) => o.done),
    ...(asked.length === 0 ? {} : { asked: asked.join(" ") }),
    ...(errors.length === 0 ? {} : { error: errors.join(" ") }),
    say,
    ...(data.length === 0 ? {} : { data: data.length === 1 ? data[0] : data }),
  };
}
