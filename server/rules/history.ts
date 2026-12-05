/** MOM-10: one turn of the day's chat, as the model reads it. */
export type ChatTurn = { role: "user" | "assistant"; text: string };

/** What the history needs of each of today's exchanges: what was said (null for a tap or redacted) and the reply. */
export type SaidAndReply = { id: string; said: string | null; reply: string | null };

/**
 * MOM-10: everything said in the app today, before the message being answered, oldest first, as
 * alternating turns. Whole exchanges are dropped from the oldest end once the total passes `maxChars`.
 * An exchange with nothing said (a tap) keeps only the house's reply; one with no reply yet keeps only
 * what was said.
 */
export function chatHistory(exchanges: readonly SaidAndReply[], current: string, maxChars: number): ChatTurn[] {
  const at = exchanges.findIndex((e) => e.id === current);
  const upTo = at === -1 ? exchanges : exchanges.slice(0, at);
  const turns = upTo.map((e) => [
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
  return kept.flat();
}
