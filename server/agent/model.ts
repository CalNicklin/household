import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { APICallError, type LanguageModelV4 } from "@ai-sdk/provider";
import { Limits, ModelKeyCheck, ModelProvider, type SetModelKeyOutput } from "@household/contracts";
import { z } from "zod";
import type { Env } from "../env.ts";
import { practiceModel } from "./practice-model.ts";

/**
 * PLT-9 / CODE-12: the provider is a setting. Every model is an AI SDK model; this is the only
 * file that names a provider, and swapping one changes no application code.
 */
export function languageModel(env: Pick<Env, "MODEL_PROVIDER" | "MODEL_ID">, apiKey: string | null = null): LanguageModelV4 {
  // PLT-12: a key set in the app wins over the server's own (read from the environment by the provider).
  const key = apiKey === null ? {} : { apiKey };
  switch (env.MODEL_PROVIDER) {
    case ModelProvider.practice:
      return practiceModel(env.MODEL_ID, apiKey);
    case ModelProvider.anthropic:
      return createAnthropic(key)(env.MODEL_ID);
    case ModelProvider.openai:
      return createOpenAI(key)(env.MODEL_ID);
  }
}

/** PLT-12: the provider refused the key (401 or 403), however deep the agent framework wrapped the error. */
function providerError(error: unknown): APICallError | null {
  for (let e: unknown = error, depth = 0; e !== null && e !== undefined && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    if (APICallError.isInstance(e)) return e;
  }
  return null;
}

export function isKeyRefused(error: unknown): boolean {
  const status = providerError(error)?.statusCode;
  return status === 401 || status === 403;
}

/**
 * The provider knows the key but won't serve it: no credit or quota left. Anthropic says so with a 400
 * about the credit balance, OpenAI with a 429 `insufficient_quota`; a payment-required 402 means the same.
 */
function isOutOfCredit(error: unknown): boolean {
  const e = providerError(error);
  if (e === null) return false;
  const said = `${e.message} ${e.responseBody ?? ""}`;
  return e.statusCode === 402 || (e.statusCode === 400 && /credit balance/i.test(said)) || (e.statusCode === 429 && /insufficient_quota/.test(said));
}

const zProviderBody = z.object({ error: z.object({ type: z.string() }) });
const codeOf = (x: unknown) => (typeof x === "object" && x !== null && "code" in x && typeof x.code === "string" ? ` ${x.code}` : "");

const NO_ANSWER = "no answer from the provider";

/**
 * PLT-12: what the provider said, in a line an adult can act on: its status, error type and words.
 * A call that got no answer shows only that (`shown`); the server log also gets the error's name and
 * code, never its message, since a failed header or connection can quote the key or the server's own
 * network. The key itself is cut out wherever it appears.
 */
function providerSaid(error: unknown, apiKey: string): { shown: string; logged: string } {
  // limit: modelKeySaidChars
  const clean = (s: string) => s.split(apiKey).join("…").slice(0, Limits.modelKeySaidChars.value);
  const e = providerError(error);
  if (e === null || e.statusCode === undefined) {
    const err = e ?? error;
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause : null;
    return { shown: NO_ANSWER, logged: clean(`${NO_ANSWER}: ${err instanceof Error ? err.name : typeof err}${codeOf(err)}${cause === null ? "" : ` (${cause.name}${codeOf(cause)})`}`) };
  }
  let type = "";
  try {
    type = ` ${zProviderBody.parse(JSON.parse(e.responseBody ?? "")).error.type}`;
  } catch {
    // No JSON body: the status and words say enough.
  }
  const said = clean(`${e.statusCode}${type}: ${e.message}`);
  return { shown: said, logged: said };
}

/**
 * PLT-12: try a key before the house keeps it: ask the configured model for a few tokens. A 401/403 is
 * the provider refusing the key; no credit left is it refusing to serve one it knows; anything else that
 * fails (network, outage, rate limit, the server's own model setting) means it couldn't be checked.
 * For a key that didn't work, `said` is what the provider answered, so the adult (and the log) can see why.
 */
export async function tryModelKey(env: Pick<Env, "MODEL_PROVIDER" | "MODEL_ID">, apiKey: string): Promise<SetModelKeyOutput> {
  try {
    await languageModel(env, apiKey).doGenerate({
      prompt: [{ role: "user", content: [{ type: "text", text: "Say ok." }] }],
      // limit: modelKeyCheckTokens
      maxOutputTokens: Limits.modelKeyCheckTokens.value,
    });
    return { result: ModelKeyCheck.ok, said: null };
  } catch (error) {
    const result = isKeyRefused(error) ? ModelKeyCheck.refused : isOutOfCredit(error) ? ModelKeyCheck.rejected : ModelKeyCheck.unreachable;
    const { shown, logged } = providerSaid(error, apiKey);
    console.warn(JSON.stringify({ event: "model-key-check", result, said: logged }));
    return { result, said: shown };
  }
}

/**
 * The agent's instructions, marked as the prompt-cache breakpoint. Tool definitions render before
 * the instructions, so one marker here caches both: they are byte-identical on every call, and a
 * message usually makes two calls (the tool, then the reply) seconds apart. The 5-minute TTL fits
 * that; the 1-hour one costs a 2x write that our gaps between messages rarely repay. Providers
 * other than Anthropic ignore the option (PLT-9).
 */
export function cachedInstructions(text: string): { role: "system"; content: string; providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } } {
  return { role: "system", content: text, providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } };
}

/**
 * Price per million tokens, in micro-dollars (QA-8, QA-10): Anthropic first-party list prices,
 * October 2026. A 5-minute cache write is 1.25x input; a cache read is $0.20 on Opus 5.5 and
 * Sonnet 5.5 and 0.1x input on Haiku 5.5. Unknown models are counted at zero.
 */
const PRICES: Record<string, { input: number; cacheWrite: number; cacheRead: number; output: number }> = {
  "practice-1": { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 },
  "claude-opus-5-5": { input: 4_000_000, cacheWrite: 5_000_000, cacheRead: 200_000, output: 20_000_000 },
  "claude-sonnet-5-5": { input: 2_000_000, cacheWrite: 2_500_000, cacheRead: 200_000, output: 10_000_000 },
  "claude-haiku-5-5": { input: 100_000, cacheWrite: 125_000, cacheRead: 10_000, output: 500_000 },
};

/** Tokens for one agent call or a sum of them. `input` is the total, cache reads and writes included. */
export type TokenUsage = { input: number; cacheRead: number; cacheWrite: number; output: number };

export function costMicros(model: string, usage: TokenUsage): number {
  const price = PRICES[model];
  if (price === undefined) return 0;
  const uncached = Math.max(0, usage.input - usage.cacheRead - usage.cacheWrite);
  return Math.round((uncached * price.input + usage.cacheWrite * price.cacheWrite + usage.cacheRead * price.cacheRead + usage.output * price.output) / 1_000_000);
}
