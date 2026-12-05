import { ActionKind, ActionLabel, type Block, type ConversationView, ExchangeState, type NotifyAction } from "@household/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { BlockHandlers } from "../blocks/BlockRenderer.tsx";
import { photoForUpload } from "../data/photo.ts";
import { say, sayWithPhoto } from "../data/send.ts";
import { useTRPC } from "../data/trpc.ts";
import { useUiState } from "../data/ui-state.tsx";
import { useUndo } from "../data/undo.tsx";
import { Composer, Conversation, type ExchangeLine, Footer, type NavLink } from "../design-system/index.ts";

const ALL: readonly NavLink[] = [
  { to: "/", label: "Today" },
  { to: "/backlog", label: "Backlog" },
  { to: "/shop", label: "Shop" },
  { to: "/lists", label: "Lists" },
  { to: "/week", label: "Week" },
  { to: "/settings", label: "Settings" },
];

/** HOME-9: plain secondary links, never a tab bar, never a badge. */
export function navFor(current: string): NavLink[] {
  return ALL.filter((n) => n.to !== current);
}

/** The newest of today's exchanges this screen has, so what is said next can be told apart from it. */
function useNewestExchange(): () => string | null | undefined {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return () => {
    const exchanges = queryClient.getQueryData(trpc.conversation.queryKey());
    return exchanges === undefined ? undefined : (exchanges.at(-1)?.id ?? null);
  };
}

/** Everything a person says or taps goes in as one message (CH-1, CH-8). */
function useSay() {
  const { about, setAbout, markSaid } = useUiState();
  const { flush } = useUndo();
  const queryClient = useQueryClient();
  const newestExchange = useNewestExchange();
  return async (text: string, spoken: boolean, photo: File | null) => {
    const ref = about?.ref;
    setAbout(null);
    // HOU-158: a delete still in its Undo window is sent first, so "add milk" after deleting milk adds it.
    // Flushed before marking what they said, so a reminder's Delete (which marks "Delete") never shows in its place.
    const flushed = flush();
    const input = { text, ...(ref === undefined ? {} : { ref }), ...(spoken ? { spoken } : {}) };
    if (photo === null) {
      markSaid(newestExchange(), text);
      void flushed.then(() => say(input)).then(() => queryClient.invalidateQueries());
      return true;
    }
    // RTN-1: a photo is sent now, never queued (RTN-2); if it can't be, the composer keeps it.
    const upload = await photoForUpload(photo);
    const before = newestExchange();
    const sent = upload !== null && (await flushed.then(() => sayWithPhoto({ ...input, photo: upload })));
    // What it was about comes back with the words and the photo, to try again.
    if (!sent) setAbout(about);
    else markSaid(before, text === "" ? "A photo" : text);
    await queryClient.invalidateQueries();
    return sent;
  };
}

/** One-tap buttons: hide the block straight away (HOME-5), then send the tap as a message. */
export function useBlockHandlers(version: number): BlockHandlers & { isHidden: (block: Block) => boolean } {
  const { hidden, hide, markSaid } = useUiState();
  const { isDeleted, remove } = useUndo();
  const queryClient = useQueryClient();
  const send = (action: NotifyAction) =>
    say({ text: action.label, ref: action.ref, action: action.kind, ...(action.value === undefined ? {} : { value: action.value }) }).then(() => queryClient.invalidateQueries());
  const newestExchange = useNewestExchange();
  return {
    isHidden: (block) => hidden.has(`${version}:${block.id}`) || isDeleted(`block:${block.id}`),
    onAction: (block: Block, action: NotifyAction) => {
      hide(`${version}:${block.id}`);
      // HOU-173: an accept's answer is news ("Pencilled in for Wednesday morning"), so the conversation opens for it.
      if (action.kind === ActionKind.accept) markSaid(newestExchange(), action.label);
      void send(action);
    },
    // HOU-174: the card stays until the screen is redrawn with its new time.
    // Its answer ("Moved: …", or that the time has gone) opens the conversation, like an accept's.
    onRetime: (_block, ref, time) => {
      const label = `Change time to ${time}`;
      markSaid(newestExchange(), label);
      void send({ kind: ActionKind.retime, label, ref, value: time });
    },
    // HOU-174: like a backlog item's Delete (HOU-158): gone at once, sent when the Undo window ends.
    // HOU-177: once sent, its answer opens the conversation: "Cancelled …", or why nothing was.
    onDelete: (block, ref, title) =>
      remove(`block:${block.id}`, `Deleted “${title}”`, () => {
        const label = ActionLabel[ActionKind.cancel];
        markSaid(newestExchange(), label);
        return send({ kind: ActionKind.cancel, label, ref });
      }),
  };
}

/**
 * HOU-179: the Backlog's "…" menu sends the same one-tap messages as a card's buttons (CH-8). Done goes
 * from the screen at once and is sent when the Undo window ends, like Delete (HOU-158); Pencil it in
 * (or Move) is sent at once, and its answer, the day and why, opens the conversation.
 */
export function useBacklogTaps(): { done: (key: string, ref: string, title: string) => void; pencil: (ref: string, label: string) => void } {
  const { markSaid } = useUiState();
  const { remove } = useUndo();
  const queryClient = useQueryClient();
  const newestExchange = useNewestExchange();
  const send = (action: NotifyAction) => say({ text: action.label, ref: action.ref, action: action.kind }).then(() => queryClient.invalidateQueries());
  return {
    // Once sent, its answer ("… is off the list") opens the conversation, as a reminder's Delete does (HOU-177).
    done: (key, ref, title) =>
      remove(
        key,
        `Done: “${title}”`,
        () => {
          const label = ActionLabel[ActionKind.done];
          markSaid(newestExchange(), label);
          return send({ kind: ActionKind.done, label, ref });
        },
        "Done",
      ),
    pencil: (ref, label) => {
      markSaid(newestExchange(), label);
      void send({ kind: ActionKind.accept, label, ref });
    },
  };
}

/** HOU-159: how many of today's exchanges show when the conversation is open ("the last few"). */
const SHOWN_EXCHANGES = 3;

const WAITING = { heading: "Asking the house", title: null, detail: "One moment…" };

/** The house's side of one exchange, as the conversation shows it. */
function houseLine(e: ConversationView[number]): ExchangeLine["house"] {
  switch (e.state) {
    case ExchangeState.waiting:
      return WAITING;
    case ExchangeState.failed:
      return { heading: "From the house", title: null, detail: "That didn't go through. Try saying it again in a moment." };
    case ExchangeState.quiet:
      return null;
    case ExchangeState.answered: {
      if (e.reply === null) return null;
      if (e.reply.pick !== null) return { heading: "The one thing", title: e.reply.pick.title, detail: e.reply.pick.why };
      return { heading: "From the house", title: null, detail: e.reply.text };
    }
  }
}

/**
 * HOU-159: today's conversation with the house, above the composer on every screen that has one.
 * What you just said shows at once, waiting for its answer, until the server has it; the answer
 * lands in the same place (MOM-2, HOU-149). Hiding it leaves one quiet link to open it again.
 */
function TodaysConversation() {
  const trpc = useTRPC();
  const { said, clearSaid, conversationOpen, setConversationOpen } = useUiState();
  const conversation = useQuery(trpc.conversation.queryOptions());
  const exchanges: ExchangeLine[] = (conversation.data ?? []).map((e) => ({ id: e.id, said: e.said, house: houseLine(e) }));
  // Ids, not times, tell what is new: the server's clock (the practice clock) can differ from this device's.
  const newest = conversation.data === undefined ? undefined : (conversation.data.at(-1)?.id ?? null);
  // The server has something newer than when it was said, so it has this: stop holding it as waiting.
  // Otherwise, after midnight empties the view, the day's first message would look unsent again.
  const arrived = said !== null && newest !== undefined && newest !== said.before;
  useEffect(() => {
    if (arrived) clearSaid();
  }, [arrived, clearSaid]);
  if (said !== null && !arrived) exchanges.push({ id: "pending", said: said.text, house: WAITING });
  return <Conversation exchanges={exchanges.slice(-SHOWN_EXCHANGES)} total={exchanges.length} open={conversationOpen} onOpen={() => setConversationOpen(true)} onClose={() => setConversationOpen(false)} />;
}

export function FooterComposer({ placeholder, label }: { placeholder: string; label?: string }) {
  const { about, setAbout } = useUiState();
  const onSend = useSay();
  return (
    <Footer>
      <TodaysConversation />
      <Composer placeholder={placeholder} {...(label === undefined ? {} : { label })} about={about?.title ?? null} onClearAbout={() => setAbout(null)} onSend={onSend} />
    </Footer>
  );
}
