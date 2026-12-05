import type { ModelKeyCheck } from "@household/contracts";
import { openText } from "../db/seal.ts";
import { tryModelKey } from "../agent/model.ts";
import type { Runtime } from "../runtime.ts";

/**
 * PLT-12: the AI provider key an adult set in the app, opened with the server's storage key, or null
 * to use the server's own. Read for each job, so a new key is used from the next message.
 */
export async function modelKeyOf(rt: Runtime): Promise<string | null> {
  const sealed = await rt.system("model-key").household.sealedModelKey();
  return sealed === null ? null : openText(rt.env.STORAGE_KEY, sealed);
}

/** PLT-12: what the provider says to a new key, before the house keeps it. */
export function checkModelKey(rt: Runtime, key: string): Promise<ModelKeyCheck> {
  return tryModelKey(rt.env, key);
}
