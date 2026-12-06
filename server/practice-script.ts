import { z } from "zod";

/**
 * GT-25 / FB-3: what the practice model reads from a message, fixed by a journey beforehand. A Playwright
 * journey that sends words only to set something up records here the exact typed tool calls a model
 * would make for them; the practice model then makes those calls for that message instead of reading
 * its words. Practice household only, never the real house (its route is mounted only for practice).
 */
export const zScriptedCalls = z
  .array(z.object({ tool: z.enum(["add", "schedule", "change", "remove", "act", "look", "confirm"]), input: z.record(z.string(), z.unknown()) }))
  .min(1);
type ScriptedCalls = z.infer<typeof zScriptedCalls>;

const scripts = new Map<string, ScriptedCalls>();

/** The calls the practice model makes for a message with exactly these words. */
export function scriptPractice(text: string, calls: ScriptedCalls): void {
  scripts.set(text.trim(), calls);
}

/** The calls fixed for a message's words, if a journey fixed any. */
export function scriptedFor(text: string): ScriptedCalls | undefined {
  return scripts.get(text.trim());
}

/** A fresh practice household forgets every script. */
export function forgetScripts(): void {
  scripts.clear();
}
