import { z } from "zod";
import { capabilitiesOf, type Capability, type Handler } from "./handler.ts";

/**
 * GT-12: the registry. It holds no rules: it looks handlers up by kind, and lists the kinds that have a
 * capability so the tools' enums and descriptions are built from what is registered (Open/Closed: a new
 * kind of thing is a new handler, never a change to a tool or to this file).
 */
export class Registry {
  readonly #handlers = new Map<string, Handler>();

  constructor(handlers: readonly Handler[] = []) {
    for (const h of handlers) this.register(h);
  }

  register(handler: Handler): this {
    if (this.#handlers.has(handler.kind)) throw new Error(`a handler for ${handler.kind} is already registered`);
    this.#handlers.set(handler.kind, handler);
    return this;
  }

  /** A copy with one more handler: a test's fake, or a new kind. */
  with(handler: Handler): Registry {
    return new Registry([...this.#handlers.values(), handler]);
  }

  get(kind: string): Handler | undefined {
    return this.#handlers.get(kind);
  }

  all(): Handler[] {
    return [...this.#handlers.values()];
  }

  /** The kinds that have a capability, in the order they were registered. */
  kinds(capability: Capability): string[] {
    return this.all()
      .filter((h) => capabilitiesOf(h).includes(capability))
      .map((h) => h.kind);
  }

  /** GT-7: every registered handler's own `attrs`, as one schema the tools accept (each handler checks its own). */
  attrs(): z.ZodType {
    const shapes = this.all().flatMap((h) => (h.attrs instanceof z.ZodObject ? [h.attrs] : []));
    return shapes.length === 0 ? z.object({}) : shapes.reduce<z.ZodObject>((all, s) => all.extend(s.partial().shape), z.object({})).describe("The kind's own fields: only those its description names.");
  }

  /** GT-10: a tool's description: what it does, then each kind's own fragment. */
  describe(capability: Capability, lead: string): string {
    const parts = this.all().flatMap((h) => {
      const fragment = h.describe[capability];
      return fragment === undefined ? [] : [`${h.kind}: ${fragment}`];
    });
    return [lead, ...parts].join("\n");
  }

  /** GT-10: a tool's input examples, from each kind's own. */
  examples(capability: Capability): { input: Record<string, unknown> }[] {
    return this.all().flatMap((h) => (h.examples?.[capability] ?? []).map((input) => ({ input })));
  }
}
