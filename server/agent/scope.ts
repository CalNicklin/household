import { ActorKind, type Channel, type LocalDate, type LongStep, type NotifyInput } from "@household/contracts";
import type { Api, Runtime } from "../runtime.ts";

/** Things a job must do after the agent step, durably and in order (PLT-10). */
export type Effects = {
  replan: LocalDate[];
  /** PLT-10: tools' long steps, each run in a child workflow that reports back to this job. */
  long: LongStep[];
  notify: NotifyInput[];
  closeRefs: { ref: string; status: "dismissed" | "done" }[];
  /** PRV-8: the only outside people the app may message are the named sitters. */
  sitterAsk: { sitter: string; date: LocalDate; from: string }[];
  /** Memory to keep in Hindsight, for this person only (PLT-6). */
  remember: string[];
  /** RTN-4: routine sessions were placed; put them on their owners' calendars. */
  sessionsToCalendar: boolean;
};

export type ToolCall = { tool: string; input: unknown; output: unknown };

/** What a tool can see: the job it runs in, the person it acts for, and the agent-actor API. */
export type JobScope = {
  rt: Runtime;
  jobId: string;
  messageId: string;
  person: string | null;
  channel: Channel;
  api: Api;
  effects: Effects;
  toolCalls: ToolCall[];
  /** RTN-1: this message came with a photo, whose words are never a reply to routines waiting. */
  withPhoto: boolean;
  /** HOU-174: the ref this message is about (the card they replied to), so "this reminder" is in the list the tools number. */
  about: string | null;
  /** HOU-174: the reminders "Reminders coming up" numbered for this message, by id, so a number names the same one to the model and the tools. null when no prompt listed them. */
  remindersShown: string[] | null;
};

export function emptyEffects(): Effects {
  return { replan: [], long: [], notify: [], closeRefs: [], sitterAsk: [], remember: [], sessionsToCalendar: false };
}

export function jobScope(rt: Runtime, jobId: string, messageId: string, person: string | null, channel: Channel): JobScope {
  return {
    rt,
    jobId,
    messageId,
    person,
    channel,
    api: rt.as({ kind: ActorKind.agent, job: jobId, onBehalfOf: person, message: messageId }),
    effects: emptyEffects(),
    toolCalls: [],
    withPhoto: false,
    about: null,
    remindersShown: null,
  };
}
