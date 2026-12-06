import { Limits } from "@household/contracts";

/**
 * MOM-9: never more than three sentences unless the person asked for more. A reply ending in a question
 * keeps that question as its last sentence (RTN-1's "Shall I save them…?"), so a cut never drops what
 * they are asked.
 */
export function clampReply(text: string, more: boolean): string {
  const trimmed = text.trim();
  if (more) return trimmed;
  // A sentence ends at . ! or ? before a space or the end, so "1.5 hours" is never split.
  const sentences = trimmed.match(/[\s\S]*?[.!?]+(?=\s|$)\s*|[\s\S]+$/g) ?? [trimmed];
  // limit: replyMaxSentences
  const max = Limits.replyMaxSentences.value;
  if (sentences.length <= max) return trimmed;
  const last = sentences.at(-1) ?? "";
  const kept = last.trim().endsWith("?") ? [...sentences.slice(0, max - 1), last.trim()] : sentences.slice(0, max);
  return kept.join("").trim();
}

export function askedForMore(text: string): boolean {
  return /\b(tell me more|more detail|explain|in detail|all of it|everything|full list|why exactly)\b/i.test(text);
}
