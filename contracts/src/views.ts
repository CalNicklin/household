/**
 * The query layer the app reads (PLT-11). Every screen is one of these views; none needs the
 * agent to compute it, and the home screen is a list of typed blocks (HOME-7).
 */
import { z } from "zod";
import { zBlock } from "./blocks.ts";
import {
  zArrival,
  zBacklogItem,
  zHouseholdSettings,
  zJob,
  zJobTrace,
  zLearnedSentence,
  zList,
  zPersonSettings,
  zProductOption,
  zQuestion,
  zRule,
  zShoppingRequest,
  zSpendMonth,
  zTimerRun,
  zWellbeingIdea,
  zWellbeingScore,
} from "./domain.ts";
import { zExchangeState, zModelKeySource, zModelProvider, zPhotoMediaType } from "./enums.ts";
import { Limits } from "./limits.ts";
import { zIsoDateTime, zLocalDate } from "./message.ts";

export const zMe = z.object({ person: z.string(), name: z.string(), healthOwner: z.boolean() });
export type Me = z.infer<typeof zMe>;

export const zScreenView = z.object({
  date: zLocalDate,
  version: z.number().int(),
  generatedAt: zIsoDateTime,
  blocks: z.array(zBlock),
});
export type ScreenView = z.infer<typeof zScreenView>;

export const zBacklogScreen = z.object({
  count: z.number().int(),
  /** HOU-179: `pencilled` when a person pencilled it in, so its menu says Move rather than Pencil it in. */
  soon: z.array(z.object({ item: zBacklogItem, slot: z.string(), pencilled: z.boolean() })),
  waiting: z.array(z.object({ item: zBacklogItem, waitingFor: z.string() })),
  justAdded: z.array(z.object({ item: zBacklogItem, byline: z.string() })),
  parked: z.array(zBacklogItem),
});
export type BacklogScreen = z.infer<typeof zBacklogScreen>;

/** HOU-153: `today` says which day is today, so the screen labels "Now" only there. */
export const zWeekDay = z.object({ date: zLocalDate, label: z.string(), today: z.boolean(), blocks: z.array(zBlock) });
export const zWeekView = z.object({ days: z.array(zWeekDay) });
export type WeekView = z.infer<typeof zWeekView>;

export const zShopView = z.object({
  basket: z.array(z.object({ sku: z.string(), name: z.string(), quantity: z.number().int() })),
  deliveryDate: zLocalDate.nullable(),
  changeUrl: z.string(),
  requests: z.array(zShoppingRequest),
  /** HOU-157: false when no shopping helper is connected, so nothing is looked for. */
  helperConnected: z.boolean(),
});
export type ShopView = z.infer<typeof zShopView>;

/** CAP-6: every shared list, in order, with its items in order. */
export const zListsView = z.array(zList);
export type ListsView = z.infer<typeof zListsView>;

/** PLT-12: the house's AI provider key as Settings shows it: never the key, only where it comes from and its last four. */
export const zModelKeyView = z.object({
  source: zModelKeySource,
  /** Whose key it is, so Settings can say where to get one. */
  provider: zModelProvider,
  last4: z.string().nullable(),
  changedAt: zIsoDateTime.nullable(),
  changedBy: z.string().nullable(),
  /** Only an adult can replace it. */
  canChange: z.boolean(),
});
export type ModelKeyView = z.infer<typeof zModelKeyView>;

export const zSettingsView = z.object({
  me: zPersonSettings,
  household: zHouseholdSettings,
  learned: z.array(zLearnedSentence),
  questions: z.array(zQuestion),
  wellbeing: z.object({ enabled: z.boolean(), recent: z.array(zWellbeingScore) }),
  ideas: z.array(zWellbeingIdea),
  rules: z.array(zRule),
  modelKey: zModelKeyView,
});
export type SettingsView = z.infer<typeof zSettingsView>;

export const zRunView = z.object({
  id: z.string(),
  item: z.string(),
  status: z.string(),
  chosen: zProductOption.nullable(),
  log: z.array(z.object({ at: zIsoDateTime, line: z.string() })),
  screenshots: z.array(z.object({ name: z.string(), url: z.string() })),
});
export type RunView = z.infer<typeof zRunView>;

export const zRunLogView = z.object({ jobs: z.array(zJob), timers: z.array(zTimerRun) });
export type RunLogView = z.infer<typeof zRunLogView>;

export const zTraceView = zJobTrace;
export const zSpendView = z.object({ months: z.array(zSpendMonth) });
export type SpendView = z.infer<typeof zSpendView>;

export const zArrivalsView = z.array(zArrival);

/** MOM-2: the one thing a `what_now` answer named, so the screen can show it as the thing plus its reason. */
export const zAnswerPick = z.object({ title: z.string(), why: z.string() });
export type AnswerPick = z.infer<typeof zAnswerPick>;

/**
 * HOU-159: today's conversation with the house, oldest first: what this person said in the app, then
 * what the house said back. Only today's, so yesterday's is gone. `said` is null when message
 * retention is off (PRV-5) and the words were never kept.
 */
export const zConversationView = z.array(
  z.object({
    id: z.string(),
    said: z.string().nullable(),
    saidAt: zIsoDateTime,
    state: zExchangeState,
    reply: z.object({ id: z.string(), text: z.string(), createdAt: zIsoDateTime, pick: zAnswerPick.nullable() }).nullable(),
  }),
);
export type ConversationView = z.infer<typeof zConversationView>;

/** What the app posts to say something to the house (same ingress as WhatsApp, CH-1). */
export const zAppMessageInput = z.object({
  text: z.string(),
  /** A block or item the person tapped before speaking (MOM-7), or a one-tap button press (CH-8). */
  ref: z.string().optional(),
  action: z.string().optional(),
  value: z.string().optional(),
  /** Set when the text came from speech (MOM-8). */
  spoken: z.boolean().optional(),
  /** RTN-1: a photo to read (a written list, a training plan), base64. RTN-2: it is read at the edge and never stored. */
  photo: z
    .object({
      mediaType: zPhotoMediaType,
      // limit: maxPhotoBytes
      data: z.base64().max(Math.ceil((Limits.maxPhotoBytes.value * 4) / 3)),
    })
    .optional(),
  /** Client-generated id: a retried POST is the same message (CH-4). */
  clientId: z.string(),
});
export type AppMessageInput = z.infer<typeof zAppMessageInput>;
export const zAppMessageOutput = z.object({ messageId: z.string(), jobId: z.string(), duplicate: z.boolean() });

/** Server-sent change events (`GET /api/live`). The client refetches the views that topic touches. */
export const LiveTopic = {
  plan: "plan",
  backlog: "backlog",
  arrivals: "arrivals",
  notifications: "notifications",
  replies: "replies",
  mode: "mode",
  shopping: "shopping",
  lists: "lists",
  learning: "learning",
  settings: "settings",
} as const;
export type LiveTopic = (typeof LiveTopic)[keyof typeof LiveTopic];

/**
 * HOU-165: offline views are per person. Every view answer names whose it is in this header, so the
 * service worker (web/public/sw.js) keeps one person's views apart from another's on a shared iPad.
 */
export const VIEW_PERSON_HEADER = "x-household-person";

/** HOU-165: the service worker's offline views live in caches named this, then the person's id. */
export const VIEWS_CACHE_PREFIX = "household-views:";

/**
 * HOU-165: person-scoped views too private to keep on the device at all: today's conversation, the
 * settings (wellbeing scores, PRV-2) and the agent's runs, run log and traces (what was said). They are sent
 * `Cache-Control: no-store`, which the service worker respects, so they never show offline.
 */
export const NO_STORE_VIEWS = ["conversation", "settings", "run", "runLog", "trace"] as const;
