/**
 * Everything outside the house. Each port has a real adapter and a practice-household fake (QA-9);
 * nothing else in the server talks to the outside world.
 */
import type { CalendarCopy, HourlyForecast, HouseCalendar, LocalDate, ProductOption } from "@household/contracts";

export interface Clock {
  now(): Date;
}

export type ExternalEvent = CalendarCopy;

export type CalendarChanges = {
  upserts: ExternalEvent[];
  deletedExternalIds: string[];
  nextSyncTokens: Record<string, string>;
  /** The shared calendar(s) were read this time, or the house reads none. */
  sharedRead: boolean;
};

/**
 * HOME-1: every calendar the house reads (Cal's, Chloe's, the shared one), each with its owner.
 * Read-only by construction: there is no method that writes to a calendar (PRV-1); the house's own
 * routine sessions go through CalendarWriter, and are left out of what is read (RTN-4).
 */
export interface CalendarSource {
  readonly calendars: readonly HouseCalendar[];
  /** What changed on each calendar since its sync token; a calendar with no token is read in full. */
  changes(syncTokens: Readonly<Record<string, string>>): Promise<CalendarChanges>;
}

/** RTN-4: a placed routine session, as the event the house makes for it. */
export type SessionEvent = { session: string; title: string; detail: string; startsAt: string; endsAt: string };

/**
 * RTN-4 / PRV-1: the one way the house writes to a calendar. It adds a placed routine session to its
 * owner's own calendar as an event marked as made by the house (HouseEventMark), and that is all: there
 * is no method that changes or deletes an event, so nothing a person made can be touched. Adding the same
 * session again finds the house's own event and makes no second one.
 */
export interface CalendarWriter {
  addSession(calendarId: string, event: SessionEvent): Promise<{ eventId: string }>;
}

/**
 * CH-6: Google's push notifications, one channel per calendar. A channel is a subscription, not an
 * event: opening or closing one changes nothing in the calendar (PRV-1).
 */
export interface CalendarPush {
  /** The calendars this pushes for. */
  readonly calendarIds: readonly string[];
  open(calendarId: string, channel: { id: string; address: string; token: string }): Promise<{ resourceId: string; expiresAt: string }>;
  close(channel: { id: string; resourceId: string }): Promise<void>;
}

export type { HourlyForecast } from "@household/contracts";

export interface WeatherSource {
  hourly(date: LocalDate, latitude: number, longitude: number, timeZone: string): Promise<HourlyForecast[]>;
}

export type OutboundButton = { label: string; data: string };

/** WhatsApp/Telegram. Send-only; inbound arrives through the adapter's webhook. */
export interface MessengerTransport {
  send(address: string, text: string, buttons: OutboundButton[]): Promise<{ externalId: string }>;
}

export interface ObjectStore {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<{ body: Uint8Array; contentType: string } | null>;
  delete(key: string): Promise<void>;
}

export type MemoryScope = { household: string; person: string };

/** PLT-6: episodic memory (phrasing, dismissals) in Hindsight, always scoped to one person and house. */
export interface EpisodicMemory {
  retain(scope: MemoryScope, content: string): Promise<void>;
  recall(scope: MemoryScope, query: string): Promise<string[]>;
  forget(scope: MemoryScope): Promise<void>;
}

/** The sealed shopping helper (AUT-2). It runs elsewhere with its own supermarket login. */
export type HelperResult =
  | { kind: "added"; product: ProductOption; log: string[]; screenshots: { name: string; png: Uint8Array }[] }
  | { kind: "needs-choice"; options: ProductOption[]; log: string[]; screenshots: { name: string; png: Uint8Array }[] }
  | { kind: "failed"; reason: string; log: string[]; screenshots: { name: string; png: Uint8Array }[] }
  /** No helper is running, so nothing was looked for: the request is kept for when one is. */
  | { kind: "not-connected"; reason: string; log: string[]; screenshots: { name: string; png: Uint8Array }[] };

export interface ShoppingHelper {
  /** False when no helper is running and nothing can be looked for yet. */
  readonly connected: boolean;
  addItem(item: string): Promise<HelperResult>;
  addProduct(sku: string): Promise<HelperResult>;
  basket(): Promise<{ items: { sku: string; name: string; quantity: number }[]; deliveryDate: LocalDate | null; changeUrl: string }>;
}

export interface Transcriber {
  transcribe(audio: Uint8Array, contentType: string): Promise<string>;
}

export type Ports = {
  clock: Clock;
  calendar: CalendarSource;
  /** RTN-4: puts routine sessions on their owners' calendars (the practice calendar, in practice). */
  calendarWriter: CalendarWriter;
  /** Only the real Google Calendar has push; the practice calendar is edited through the same webhook path. */
  calendarPush?: CalendarPush;
  weather: WeatherSource;
  messenger: MessengerTransport;
  objects: ObjectStore;
  memory: EpisodicMemory;
  shopping: ShoppingHelper;
  transcriber: Transcriber;
};
