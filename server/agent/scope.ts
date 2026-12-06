import { ActorKind, type Channel } from "@household/contracts";
import type { Api, Runtime } from "../runtime.ts";
import type { Effect } from "./effects.ts";
import type { InViewItem } from "./handler.ts";

/** GT-19: one tool call, with the kind of thing its handler is about (or the tool's own name for a tap). */
export type ToolCall = { tool: string; kind?: string | undefined; input: unknown; output: unknown };

/** What a tool can see: the job it runs in, the person it acts for, and the agent-actor API. */
export type JobScope = {
  rt: Runtime;
  jobId: string;
  messageId: string;
  person: string | null;
  channel: Channel;
  api: Api;
  /** GT-15: what the job does once the agent step is over. Only `run.ts` adds to it, from what handlers return. */
  effects: Effect[];
  toolCalls: ToolCall[];
  /** RTN-1: this message came with a photo, whose words are never a reply to things waiting. */
  withPhoto: boolean;
  /** The ref this message is about (the card they replied to), marked (About) In view. */
  about: string | null;
  /** GT-4: what In view numbered for this message, so a number names the same thing to the model and the tools. */
  inView: InViewItem[];
  /** HOU-148: positions claimed by things one message makes, so parallel calls get distinct ones and a retried job finds each again. */
  claimed: Record<string, number>;
};

/** HOU-148: the next position for things of this key made by this job; claimed before anything is awaited. */
export function claim(scope: JobScope, key: string): number {
  const n = scope.claimed[key] ?? 0;
  scope.claimed[key] = n + 1;
  return n;
}

export function jobScope(rt: Runtime, jobId: string, messageId: string, person: string | null, channel: Channel): JobScope {
  return {
    rt,
    jobId,
    messageId,
    person,
    channel,
    api: rt.as({ kind: ActorKind.agent, job: jobId, onBehalfOf: person, message: messageId }),
    effects: [],
    toolCalls: [],
    withPhoto: false,
    about: null,
    inView: [],
    claimed: {},
  };
}
