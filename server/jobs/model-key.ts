import type { SetModelKeyOutput } from "@household/contracts";
import { openText } from "../db/seal.ts";
import { tryModelKey } from "../agent/model.ts";
import type { Runtime } from "../runtime.ts";

/**
 * PLT-12: the AI provider key an adult set in the app, opened with the server's storage key, or null
 * to use the server's own. Read for each job, so a new key is used from the next message. One that
 * won't open (the storage key was changed) is logged, never shown, and the server's own is used, so the
 * house still answers; if that one is refused too, the reply points to Settings.
 */
export async function modelKeyOf(rt: Runtime): Promise<string | null> {
  const sealed = await rt.system("model-key").household.sealedModelKey();
  if (sealed === null) return null;
  try {
    return openText(rt.env.STORAGE_KEY, sealed);
  } catch {
    console.warn(JSON.stringify({ event: "model-key-unreadable", using: "server" }));
    return null;
  }
}

/** PLT-12: what the provider says to a new key, before the house keeps it. */
export function checkModelKey(rt: Runtime, key: string): Promise<SetModelKeyOutput> {
  return tryModelKey(rt.env, key);
}
