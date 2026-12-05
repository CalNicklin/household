import { ActorKind, Domain, Limits, type PhotoMediaType } from "@household/contracts";
import { closePool, connectDomain, type DomainDb } from "./db/index.ts";
import * as backlog from "./domains/backlog/schema.ts";
import { backlogRouter } from "./domains/backlog/router.ts";
import * as calendar from "./domains/calendar/schema.ts";
import { calendarRouter } from "./domains/calendar/router.ts";
import * as health from "./domains/health/schema.ts";
import { healthRouter } from "./domains/health/router.ts";
import * as household from "./domains/household/schema.ts";
import { householdRouter } from "./domains/household/router.ts";
import * as jobs from "./domains/jobs/schema.ts";
import { jobsRouter } from "./domains/jobs/router.ts";
import * as learning from "./domains/learning/schema.ts";
import { learningRouter } from "./domains/learning/router.ts";
import * as lists from "./domains/lists/schema.ts";
import { listsRouter } from "./domains/lists/router.ts";
import * as parcels from "./domains/parcels/schema.ts";
import { parcelsRouter } from "./domains/parcels/router.ts";
import * as plans from "./domains/plans/schema.ts";
import { plansRouter } from "./domains/plans/router.ts";
import * as shopping from "./domains/shopping/schema.ts";
import { shoppingRouter } from "./domains/shopping/router.ts";
import * as wellbeing from "./domains/wellbeing/schema.ts";
import { wellbeingRouter } from "./domains/wellbeing/router.ts";
import type { Env } from "./env.ts";
import { LiveBus } from "./live/bus.ts";
import type { Ports } from "./ports.ts";
import { type Actor, createCallerFactory, router } from "./trpc.ts";

export const schemas = { household, calendar, backlog, plans, parcels, learning, wellbeing, jobs, health, shopping, lists } as const satisfies Record<Domain, Record<string, unknown>>;

type Dbs = { [D in Domain]: DomainDb<(typeof schemas)[D]> };

export function connectAll(env: Env): Dbs {
  return {
    household: connectDomain(env.DATABASE_URL, env.DB_PREFIX, Domain.household, household),
    calendar: connectDomain(env.DATABASE_URL, env.DB_PREFIX, Domain.calendar, calendar),
    backlog: connectDomain(env.DATABASE_URL, env.DB_PREFIX, Domain.backlog, backlog),
    plans: connectDomain(env.DATABASE_URL, env.DB_PREFIX, Domain.plans, plans),
    parcels: connectDomain(env.DATABASE_URL, env.DB_PREFIX, Domain.parcels, parcels),
    learning: connectDomain(env.DATABASE_URL, env.DB_PREFIX, Domain.learning, learning),
    wellbeing: connectDomain(env.DATABASE_URL, env.DB_PREFIX, Domain.wellbeing, wellbeing),
    jobs: connectDomain(env.DATABASE_URL, env.DB_PREFIX, Domain.jobs, jobs),
    health: connectDomain(env.DATABASE_URL, env.DB_PREFIX, Domain.health, health),
    shopping: connectDomain(env.DATABASE_URL, env.DB_PREFIX, Domain.shopping, shopping),
    lists: connectDomain(env.DATABASE_URL, env.DB_PREFIX, Domain.lists, lists),
  };
}

/** One router per domain (CODE-5), each built over its own database only. */
function buildAppRouter(dbs: Dbs, timeZone: string, healthOwner: string | null) {
  return router({
    household: householdRouter(dbs.household),
    calendar: calendarRouter(dbs.calendar, timeZone),
    backlog: backlogRouter(dbs.backlog, timeZone),
    plans: plansRouter(dbs.plans),
    parcels: parcelsRouter(dbs.parcels),
    learning: learningRouter(dbs.learning),
    wellbeing: wellbeingRouter(dbs.wellbeing),
    jobs: jobsRouter(dbs.jobs),
    health: healthRouter(dbs.health, healthOwner),
    shopping: shoppingRouter(dbs.shopping),
    lists: listsRouter(dbs.lists),
  });
}
type AppRouter = ReturnType<typeof buildAppRouter>;
const callerFactory = (r: AppRouter) => createCallerFactory(r);
export type Api = ReturnType<ReturnType<typeof callerFactory>>;

export type HeldPhoto = { bytes: Uint8Array; mediaType: PhotoMediaType };

/**
 * RTN-1 / RTN-2: a photo sent with a message, held in this process's memory (never in a database or
 * object storage) under the message's duplicate-check key, from the moment the app's adapter takes it
 * until its job has shown it to the agent. One whose job never ran is dropped once it is too old, and
 * the oldest goes first when too many are held, so photos can't pile up.
 */
class PhotoHold {
  readonly #photos = new Map<string, HeldPhoto & { at: number }>();
  readonly #now: () => number;
  constructor(now: () => number) {
    this.#now = now;
  }

  /** Drop every photo held too long; run on every hold and get, so none outlives its time. */
  #sweep(now: number): void {
    // limit: photoHoldMs
    for (const [k, p] of this.#photos) if (now - p.at > Limits.photoHoldMs.value) this.#photos.delete(k);
  }

  hold(key: string, photo: HeldPhoto): void {
    const now = this.#now();
    this.#sweep(now);
    this.#photos.delete(key);
    this.#photos.set(key, { ...photo, at: now });
    // limit: photosHeld
    while (this.#photos.size > Limits.photosHeld.value) {
      const oldest = this.#photos.keys().next().value;
      if (oldest === undefined) break;
      this.#photos.delete(oldest);
    }
  }

  get(key: string): HeldPhoto | null {
    this.#sweep(this.#now());
    const p = this.#photos.get(key);
    return p === undefined ? null : { bytes: p.bytes, mediaType: p.mediaType };
  }

  drop(key: string): void {
    this.#photos.delete(key);
  }
}

export type Runtime = {
  env: Env;
  ports: Ports;
  dbs: Dbs;
  bus: LiveBus;
  /** RTN-2: photos waiting for their job, in memory only. */
  photos: PhotoHold;
  timeZone: string;
  /** A tRPC caller acting as `actor`: the only way code outside a domain reads or writes it. */
  as(actor: Actor): Api;
  system(reason: string): Api;
  close(): Promise<void>;
};

export async function createRuntime(env: Env, ports: Ports): Promise<Runtime> {
  const dbs = connectAll(env);
  const settings = await dbs.household.query.settings.findFirst();
  const timeZone = settings?.timezone ?? "Europe/London";
  const healthOwner = settings?.healthOwner ?? null;
  const appRouter = buildAppRouter(dbs, timeZone, healthOwner);
  const factory = callerFactory(appRouter);
  const bus = new LiveBus();
  const as = (actor: Actor): Api => factory({ actor, now: ports.clock.now(), publish: (t) => bus.publish(t) });
  return {
    env,
    ports,
    dbs,
    bus,
    photos: new PhotoHold(() => ports.clock.now().getTime()),
    timeZone,
    as,
    system: (reason) => as({ kind: ActorKind.system, reason }),
    close: async () => {
      await Promise.all(Object.values(dbs).map((db) => closePool(db.$client)));
    },
  };
}
