import { ActionKind, HandlerKind } from "@household/contracts";

/** MOM-10: one turn of the day's chat, as the model reads it. */
export type ChatTurn = { role: "user" | "assistant"; text: string };

/** What the history needs of each of today's exchanges: what was said (null for a tap) and the reply. */
export type SaidAndReply = { id: string; said: string | null; reply: string | null };

/**
 * MOM-10: stands in for something the person said that the house didn't keep (PRV-5, retention off),
 * so the house's own replies, its questions included, still reach the model in order.
 */
export const notKept = "(The house doesn't keep what people say, so this message is gone.)";

/** What the chat needs of an exchange to decide whether it shows. */
export type ChatExchange = { tap: boolean; action: ActionKind | null; job: { toolCalls: readonly { tool: string; kind?: string | undefined; input: unknown }[] } | null };

/** HOU-179: a tap on a card that is a backlog item (read from its tool call's kind and the ref it names, GT-19). */
function backlogTap(toolCalls: readonly { tool: string; kind?: string | undefined; input: unknown }[]): boolean {
  const call = toolCalls.find((c) => c.kind === HandlerKind.card);
  const input: unknown = call?.input;
  return typeof input === "object" && input !== null && "ref" in input && typeof input.ref === "string" && input.ref.startsWith("backlog:");
}

/**
 * HOU-159: whether an exchange is in the chat. Everything said is; taps are not, except those whose
 * answer is news. HOU-173: an accept ("Pencilled in for Wednesday morning"). HOU-174: a reminder's
 * Change time ("Moved: …", or that the time has already gone). HOU-177: its Delete ("Cancelled …", or
 * that it was already done), so a Delete that changed nothing never passes unseen. HOU-179: a backlog
 * item's Done, sent when its Undo window ends, as a reminder's Delete is. MOM-10: the model reads the
 * same exchanges the person sees.
 */
export function shownInChat(e: ChatExchange): boolean {
  if (!e.tap) return true;
  if (e.action === ActionKind.accept || e.action === ActionKind.retime || e.action === ActionKind.cancel) return true;
  return e.action === ActionKind.done && backlogTap(e.job?.toolCalls ?? []);
}

/**
 * MOM-10: everything said in the app today, before the message being answered, oldest first, as
 * alternating turns that start with something the person said, as the model expects. Whole exchanges
 * are dropped from the oldest end once the total passes `maxChars`. An exchange with nothing said (a
 * tap) keeps only the house's reply, joined to the reply before it; one with no reply yet keeps only
 * what was said, joined to what is said next (a last one like that sits next to the message being
 * answered, which the provider joins the same way). A message that isn't in today's list (a retry
 * after midnight) gets nothing: its day's chat is over.
 */
export function chatHistory(exchanges: readonly SaidAndReply[], current: string, maxChars: number): ChatTurn[] {
  const at = exchanges.findIndex((e) => e.id === current);
  if (at === -1) return [];
  const turns = exchanges.slice(0, at).map((e) => [
    ...(e.said === null || e.said.trim() === "" ? [] : [{ role: "user" as const, text: e.said }]),
    ...(e.reply === null || e.reply.trim() === "" ? [] : [{ role: "assistant" as const, text: e.reply }]),
  ]);
  const kept: ChatTurn[][] = [];
  let used = 0;
  for (const t of turns.toReversed()) {
    const size = t.reduce((n, x) => n + x.text.length, 0);
    if (used + size > maxChars) break;
    kept.unshift(t);
    used += size;
  }
  const alternating: ChatTurn[] = [];
  for (const turn of kept.flat()) {
    const last = alternating.at(-1);
    if (last === undefined && turn.role === "assistant") continue;
    if (last?.role === turn.role) alternating[alternating.length - 1] = { role: turn.role, text: `${last.text}\n\n${turn.text}` };
    else alternating.push(turn);
  }
  return alternating;
}
