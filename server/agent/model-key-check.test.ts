import { randomBytes } from "node:crypto";
import { ModelKeyCheck, ModelProvider } from "@household/contracts";
import { afterEach, describe, expect, test, vi } from "vitest";
import { tryModelKey } from "./model.ts";

/** PLT-12: trying a key with the real Anthropic provider, its answers stubbed; the key is made up per run. */
const env = { MODEL_PROVIDER: ModelProvider.anthropic, MODEL_ID: "claude-test" };
const key = () => `sk-ant-${randomBytes(24).toString("hex")}`;
const answer = (status: number, type: string, message: string) => async () =>
  new Response(JSON.stringify({ type: "error", error: { type, message } }), { status, headers: { "content-type": "application/json" } });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PLT-12: what the provider said about a key that didn't work", () => {
  test("[PLT-12] a refused key: the status, error type and the provider's words", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(answer(401, "authentication_error", "invalid x-api-key")));
    expect(await tryModelKey(env, key())).toEqual({ result: ModelKeyCheck.refused, said: "401 authentication_error: invalid x-api-key" });
  });

  test("[PLT-12] no credit is told apart; a model the account can't use says so instead of 'try again'", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(answer(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API.")));
    expect((await tryModelKey(env, key())).result).toBe(ModelKeyCheck.rejected);
    vi.stubGlobal("fetch", vi.fn(answer(404, "not_found_error", "model: claude-test")));
    expect(await tryModelKey(env, key())).toEqual({ result: ModelKeyCheck.unreachable, said: "404 not_found_error: model: claude-test" });
  });

  test("[PLT-12] a call that got no answer never repeats the key, even where the failure quotes it, nor logs it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const k = key();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError(`Headers.append: "${k}" is an invalid header value.`);
      }),
    );
    const { result, said } = await tryModelKey(env, k);
    expect(result).toBe(ModelKeyCheck.unreachable);
    expect(said).not.toBeNull();
    expect(said).toBe("no answer from the provider");
    expect(JSON.stringify(warn.mock.calls)).not.toContain(k);
  });

  test("[PLT-12] a provider answer that quotes the key has it cut out, on screen and in the log", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const k = key();
    vi.stubGlobal("fetch", vi.fn(answer(400, "invalid_request_error", `key ${k} is not valid here`)));
    const { said } = await tryModelKey(env, k);
    expect(said).toBe("400 invalid_request_error: key … is not valid here");
    expect(JSON.stringify(warn.mock.calls)).not.toContain(k);
  });

  test("[PLT-12] a connection that fails, quoting the key and the server's network, shows only that there was no answer", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const k = key();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed", { cause: Object.assign(new Error(`connect ECONNREFUSED 10.0.0.5:3128 for ${k}`), { code: "ECONNREFUSED" }) });
      }),
    );
    const { result, said } = await tryModelKey(env, k);
    expect(result).toBe(ModelKeyCheck.unreachable);
    expect(said).toBe("no answer from the provider");
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(k);
    expect(logged).not.toContain("10.0.0.5");
    expect(logged).toContain("ECONNREFUSED");
  });
});
