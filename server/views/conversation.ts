import { type AnswerPick, type ConversationView, ExchangeState, JobStatus, ViewKind, zAnswerPick } from "@household/contracts";
import { shownInChat } from "../rules/history.ts";
import type { Runtime } from "../runtime.ts";
import { localDate, startOfLocalDay } from "../time.ts";

/** GT-19: the one-thing view's pick, when a look at it named one thing (its `data`). */
function pickOf(toolCalls: readonly { tool: string; kind?: string | undefined; output: unknown }[]): AnswerPick | null {
  const call = toolCalls.findLast((c) => c.kind === ViewKind.oneThing);
  const output: unknown = call?.output;
  if (typeof output !== "object" || output === null || !("data" in output)) return null;
  const parsed = zAnswerPick.safeParse(output.data);
  return parsed.success ? { title: parsed.data.title, why: parsed.data.why } : null;
}

/**
 * HOU-159: today's conversation between this person and the house, oldest first: each thing they
 * said in the app (taps are not things said) and the house's reply. Only today's, in the house's
 * time zone, so yesterday's is gone. HOU-149: an answer from a look at the one thing also carries the one thing
 * it named, so the screen shows the thing and its reason rather than prose. HOU-173: an accept tap
 * is an exception, so its answer ("Pencilled in for Wednesday morning") shows as the confirmation; so
 * is a reminder's Change time (HOU-174), and its Delete (HOU-177: "Cancelled …", or why it wasn't).
 * HOU-179: so is a backlog item's Done ("… is off the list", or that it already was).
 */
export async function conversationView(rt: Runtime, person: string): Promise<ConversationView> {
  const api = rt.system("views");
  const since = startOfLocalDay(localDate(rt.ports.clock.now(), rt.timeZone), rt.timeZone).toISOString();
  // HOU-173, HOU-174, HOU-177, HOU-179: the taps whose answer is news show (server/rules/history.ts).
  const exchanges = (await api.jobs.exchanges({ person, since })).filter(shownInChat);
  return exchanges.map((e) => {
    const said = e.redacted || e.text.trim() === "" ? null : e.text;
    if (e.reply !== null) return { id: e.id, said, saidAt: e.receivedAt, state: ExchangeState.answered, reply: { ...e.reply, pick: e.job === null ? null : pickOf(e.job.toolCalls) } };
    return { id: e.id, said, saidAt: e.receivedAt, state: stateWithoutReply(e.job?.status ?? null), reply: null };
  });
}

/** An exchange with no reply yet: still going, finished with nothing to say, or failed. */
function stateWithoutReply(status: JobStatus | null): ExchangeState {
  if (status === JobStatus.failed) return ExchangeState.failed;
  if (status === JobStatus.succeeded) return ExchangeState.quiet;
  return ExchangeState.waiting;
}
