import {
  ActorKind,
  Limits,
  ModelKeyCheck,
  ModelKeySource,
  type ModelKeyView,
  PersonRole,
  zBacklogScreen,
  zBacklogSetTagsInput,
  zConversationView,
  zEditRhythmInput,
  zForgetSentenceInput,
  zHealthEntryInput,
  zHouseholdSettingsPatch,
  zIdInput,
  zListCreateInput,
  zListItemAddInput,
  zListItemCheckInput,
  zListItemRenameInput,
  zListsView,
  zListUpdateInput,
  zMe,
  zModelKeyInput,
  zPersonSettingsPatch,
  zRunLogView,
  zRunView,
  zScreenInput,
  zScreenView,
  zSetModelKeyOutput,
  zSettingsView,
  zShopView,
  zSpendView,
  zTraceView,
  zWeekView,
  zWellbeingIdeaInput,
} from "@household/contracts";
import { TRPCError } from "@trpc/server";
import { sealText } from "../db/seal.ts";
import type { Runtime } from "../runtime.ts";
import { localDate } from "../time.ts";
import { personProcedure, router } from "../trpc.ts";
import { backlogScreen } from "./backlog.ts";
import { learnedSentences } from "./learned.ts";
import { runView, traceView } from "./runs.ts";
import { conversationView } from "./conversation.ts";
import { screenView } from "./screen.ts";
import { weekView } from "./week.ts";

/** What the views may ask the composition root to start; views never reach the coordinator themselves. */
export type ViewHooks = {
  /** HOU-149: start today's plan through the coordinator, at most once an hour. */
  planToday: (build: string | null) => Promise<unknown>;
  /** PLT-12: try a new AI provider key with the provider before the house keeps it. */
  checkModelKey: (key: string) => Promise<ModelKeyCheck>;
};

/** PLT-12: the house's AI key as Settings shows it: where it comes from, its last four, who changed it. */
async function modelKeyView(rt: Runtime, person: string): Promise<ModelKeyView> {
  const api = rt.system("views");
  const people = await api.household.people();
  const status = await api.household.modelKeyStatus();
  const canChange = people.find((p) => p.id === person)?.role === PersonRole.adult;
  const provider = rt.env.MODEL_PROVIDER;
  if (status === null) return { source: ModelKeySource.server, provider, last4: null, changedAt: null, changedBy: null, canChange };
  return { source: ModelKeySource.settings, provider, last4: status.last4, changedAt: status.changedAt, changedBy: people.find((p) => p.id === status.changedBy)?.name ?? null, canChange };
}

/**
 * The query layer the app reads and the few direct edits a person makes to their own things
 * (PLT-11). Everything said to the house goes through POST /api/messages instead.
 */
export function viewsRouter(rt: Runtime, hooks: ViewHooks) {
  const me = (person: string) => rt.as({ kind: ActorKind.person, person });
  // PLT-12: each try of a new AI key is a real provider call, so each person gets a few an hour.
  const keyTries = new Map<string, number[]>();
  const mayTryKey = (person: string): boolean => {
    const now = rt.ports.clock.now().getTime();
    const recent = (keyTries.get(person) ?? []).filter((t) => now - t < 3_600_000);
    // limit: modelKeyChecksPerHour
    const allowed = recent.length < Limits.modelKeyChecksPerHour.value;
    if (allowed) recent.push(now);
    keyTries.set(person, recent);
    return allowed;
  };
  return router({
    me: personProcedure.output(zMe).query(async ({ ctx }) => {
      const people = await rt.system("views").household.people();
      const settings = await rt.system("views").household.settings();
      const person = people.find((p) => p.id === ctx.actor.person);
      if (person === undefined) throw new TRPCError({ code: "NOT_FOUND" });
      return { person: person.id, name: person.name, healthOwner: settings.healthOwner === person.id };
    }),
    screen: personProcedure.input(zScreenInput).output(zScreenView).query(async ({ ctx, input }) => screenView(rt, ctx.actor.person, input.date ?? localDate(rt.ports.clock.now(), rt.timeZone), hooks.planToday)),
    week: personProcedure.output(zWeekView).query(async ({ ctx }) => weekView(rt, ctx.actor.person)),
    backlog: personProcedure.output(zBacklogScreen).query(async () => backlogScreen(rt)),
    shop: personProcedure.output(zShopView).query(async () => {
      const basket = await rt.ports.shopping.basket();
      return { basket: basket.items, deliveryDate: basket.deliveryDate, changeUrl: basket.changeUrl, requests: await rt.system("views").shopping.recent(), helperConnected: rt.ports.shopping.connected };
    }),
    /** CAP-6: the shared lists. Every change publishes `lists`, so every open screen refetches this. */
    lists: personProcedure.output(zListsView).query(async () => rt.system("views").lists.list()),
    /**
     * PLT-12: an adult replaces the house's AI provider key. It is tried with the provider first; only a
     * key the provider takes is kept, sealed with the server's storage key. The key itself is never
     * logged, returned or stored in plain text.
     */
    setModelKey: personProcedure
      .input(zModelKeyInput)
      .output(zSetModelKeyOutput)
      .mutation(async ({ ctx, input }) => {
        const people = await rt.system("views").household.people();
        if (people.find((p) => p.id === ctx.actor.person)?.role !== PersonRole.adult) throw new TRPCError({ code: "FORBIDDEN", message: "PLT-12: only an adult can change the house's AI key" });
        if (!mayTryKey(ctx.actor.person)) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "PLT-12: too many keys tried in the last hour" });
        const result = await hooks.checkModelKey(input.key);
        if (result === ModelKeyCheck.ok) await me(ctx.actor.person).household.storeModelKey({ sealed: sealText(rt.env.STORAGE_KEY, input.key), last4: input.key.slice(-4) });
        return { result };
      }),
    settings: personProcedure.output(zSettingsView).query(async ({ ctx }) => {
      const api = rt.system("views");
      const today = localDate(rt.ports.clock.now(), rt.timeZone);
      const mine = await api.household.personSettings({ person: ctx.actor.person });
      const from = new Date(rt.ports.clock.now().getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
      return {
        me: mine,
        household: await api.household.settings(),
        learned: await learnedSentences(rt),
        questions: await api.learning.questions(),
        wellbeing: { enabled: mine.wellbeingEnabled, recent: mine.wellbeingEnabled ? await api.wellbeing.scores({ person: ctx.actor.person, from, to: today }) : [] },
        ideas: await api.household.wellbeingIdeas(),
        rules: await api.household.rules(),
        modelKey: await modelKeyView(rt, ctx.actor.person),
      };
    }),
    conversation: personProcedure.output(zConversationView).query(async ({ ctx }) => conversationView(rt, ctx.actor.person)),
    run: personProcedure.input(zIdInput).output(zRunView.nullable()).query(async ({ input }) => runView(rt, input.id)),
    trace: personProcedure.input(zIdInput).output(zTraceView.nullable()).query(async ({ input }) => traceView(rt, input.id)),
    runLog: personProcedure.output(zRunLogView).query(async () => ({ jobs: await rt.system("views").jobs.recentJobs(), timers: await rt.system("views").jobs.timerRuns() })),
    spend: personProcedure.output(zSpendView).query(async () => ({ months: await rt.system("views").jobs.spendByMonth() })),

    setTags: personProcedure.input(zBacklogSetTagsInput).mutation(async ({ ctx, input }) => me(ctx.actor.person).backlog.setTags(input)),
    bringBack: personProcedure.input(zIdInput).mutation(async ({ ctx, input }) => me(ctx.actor.person).backlog.bringBack(input)),
    removeBacklog: personProcedure.input(zIdInput).mutation(async ({ ctx, input }) => me(ctx.actor.person).backlog.remove(input)),
    updateMySettings: personProcedure.input(zPersonSettingsPatch).mutation(async ({ ctx, input }) => me(ctx.actor.person).household.updateMySettings(input)),
    updateHousehold: personProcedure.input(zHouseholdSettingsPatch).mutation(async ({ ctx, input }) => {
      const result = await me(ctx.actor.person).household.updateSettings(input);
      if (input.retainMessages === false) await rt.system("PRV-5 retention off").jobs.redactAll();
      return result;
    }),
    editRhythm: personProcedure.input(zEditRhythmInput).mutation(async ({ ctx, input }) => me(ctx.actor.person).learning.editRhythm(input)),
    forgetSentence: personProcedure.input(zForgetSentenceInput).mutation(async ({ ctx, input }) => {
      if (input.kind === "rhythm") await me(ctx.actor.person).learning.forgetRhythm({ id: input.id });
      else await me(ctx.actor.person).learning.forgetPreference({ id: input.id });
    }),
    addWellbeingIdea: personProcedure.input(zWellbeingIdeaInput).mutation(async ({ ctx, input }) => me(ctx.actor.person).household.addWellbeingIdea(input)),
    removeWellbeingIdea: personProcedure.input(zIdInput).mutation(async ({ ctx, input }) => me(ctx.actor.person).household.removeWellbeingIdea(input)),
    // CAP-6: a person's own taps on the Lists screen, as that person (PRV-1).
    createList: personProcedure.input(zListCreateInput).mutation(async ({ ctx, input }) => me(ctx.actor.person).lists.createList(input)),
    updateList: personProcedure.input(zListUpdateInput).mutation(async ({ ctx, input }) => me(ctx.actor.person).lists.updateList(input)),
    removeList: personProcedure.input(zIdInput).mutation(async ({ ctx, input }) => me(ctx.actor.person).lists.removeList(input)),
    addListItem: personProcedure.input(zListItemAddInput.omit({ sourceMessage: true })).mutation(async ({ ctx, input }) => me(ctx.actor.person).lists.addItem({ ...input, sourceMessage: null })),
    setListItemChecked: personProcedure.input(zListItemCheckInput).mutation(async ({ ctx, input }) => me(ctx.actor.person).lists.setChecked(input)),
    renameListItem: personProcedure.input(zListItemRenameInput).mutation(async ({ ctx, input }) => me(ctx.actor.person).lists.renameItem(input)),
    removeListItem: personProcedure.input(zIdInput).mutation(async ({ ctx, input }) => me(ctx.actor.person).lists.removeItem(input)),
    // HOU-158: a person deletes a shopping request that went nowhere, as that person (PRV-1).
    removeShopRequest: personProcedure.input(zIdInput).mutation(async ({ ctx, input }) => me(ctx.actor.person).shopping.remove(input)),
    addHealthEntry: personProcedure.input(zHealthEntryInput).mutation(async ({ ctx, input }) => me(ctx.actor.person).health.add(input)),
  });
}
export type ViewsRouter = ReturnType<typeof viewsRouter>;
