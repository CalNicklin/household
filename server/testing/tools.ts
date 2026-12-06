import { Channel } from "@household/contracts";
import type { InViewItem } from "../agent/handler.ts";
import { houseRegistry } from "../agent/handlers/index.ts";
import { buildInView } from "../agent/in-view.ts";
import type { ToolResult } from "../agent/run.ts";
import { jobScope } from "../agent/scope.ts";
import { houseTools } from "../agent/tools.ts";
import type { Runtime } from "../runtime.ts";

type Tools = ReturnType<typeof houseTools>;

/**
 * GT-6..GT-11: a job's seven tools for a test, as the agent gets them: the job's scope, its In view list
 * built from every registered handler, and the tools numbering things the same way.
 */
export async function agentTools(rt: Runtime, person: string | null, options: { channel?: Channel; job?: string; message?: string; about?: string; withPhoto?: boolean } = {}) {
  const scope = jobScope(rt, options.job ?? "job-tools", options.message ?? "msg-tools", person, options.channel ?? Channel.app);
  scope.about = options.about ?? null;
  scope.withPhoto = options.withPhoto ?? false;
  const registry = houseRegistry();
  await buildInView(scope, registry);
  const tools = houseTools(scope, registry);
  /** One tool call, as the model makes it. */
  const call = async (name: keyof Tools, input: unknown): Promise<ToolResult> => {
    const execute = tools[name].execute as ((input: unknown, context: unknown) => Promise<ToolResult>) | undefined;
    if (execute === undefined) throw new Error(`${name} has no execute`);
    return execute(input, {});
  };
  /** The In view number of the first thing that fits. */
  const ref = (fits: (item: InViewItem) => boolean): number => {
    const item = scope.inView.find(fits);
    if (item === undefined) throw new Error("nothing like that is In view");
    return item.n;
  };
  return { scope, registry, tools, call, ref };
}
