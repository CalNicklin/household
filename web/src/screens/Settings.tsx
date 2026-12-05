import {
  DeliveryChannel,
  DeliveryChannelLabel,
  type LearnedSentence,
  ModelKeyCheck,
  ModelKeySource,
  type ModelKeyView,
  ModelProvider,
  type Rule,
  Urgency,
  UrgencyLabel,
  WeekdayLabel,
  WellbeingFactorLabel,
} from "@household/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTRPC } from "../data/trpc.ts";
import { BacklogRow, Button, Card, Field, Form, Grid3, Header, ListCard, Page, Row, Section, Segmented, Stack, Stepper, Table, Text, TextInput, Toggle } from "../design-system/index.ts";
import { navFor } from "./common.tsx";

const hour = (h: number) => `${String(h).padStart(2, "0")}:00`;

function ruleSentence(rule: Rule): string {
  const spec = rule.spec;
  switch (spec.kind) {
    case "bins":
      return `Bins are collected on ${WeekdayLabel[spec.collectionDay]}: ${spec.evenWeeks.join(" + ")} one week, ${spec.oddWeeks.join(" + ")} the next.`;
    case "chore":
      return `${spec.title} every ${spec.everyDays} days.`;
  }
}

function everyDaysIn(text: string): number | null {
  const m = /every (\d+) days?/.exec(text);
  return m?.[1] === undefined ? null : Number(m[1]);
}

/** LRN-7: everything it has learned, as plain sentences. Delete one and it forgets. */
function Learned({ sentence }: { sentence: LearnedSentence }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const refresh = { onSuccess: () => queryClient.invalidateQueries() };
  const forget = useMutation(trpc.forgetSentence.mutationOptions(refresh));
  const edit = useMutation(trpc.editRhythm.mutationOptions(refresh));
  const every = sentence.kind === "rhythm" ? everyDaysIn(sentence.text) : null;
  return (
    <BacklogRow title={sentence.text} meta="">
      <Row>
        {every === null ? null : <Stepper label={`days between, ${sentence.text}`} value={every} min={1} max={60} format={(n) => `about every ${n} days`} onChange={(n) => edit.mutate({ id: sentence.id, everyDays: n })} />}
        <Button variant="ghost" onClick={() => forget.mutate({ id: sentence.id, kind: sentence.kind })}>
          Forget this
        </Button>
      </Row>
    </BacklogRow>
  );
}

function HealthEntry() {
  const trpc = useTRPC();
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [heavy, setHeavy] = useState(true);
  const [saved, setSaved] = useState(false);
  const add = useMutation(trpc.addHealthEntry.mutationOptions({ onSuccess: () => setSaved(true) }));
  return (
    <Section label="Health tracking (only you)">
      <Card>
        <Form label="Add a health day" onSubmit={() => add.mutate({ date, heavy })}>
          <Text tone="muted" small>
            Stored separately and only you can add to it. It counts towards your score only if you turn that on above, and the app never mentions it.
          </Text>
          <Field label="Day">
            <TextInput label="Day" type="date" value={date} onChange={setDate} />
          </Field>
          <Field label="A heavy day">
            <Toggle label="A heavy day" checked={heavy} onChange={setHeavy} />
          </Field>
          <Button type="submit" variant="primary">
            Save
          </Button>
          {saved ? <Text tone="suggestion">Saved.</Text> : null}
        </Form>
      </Card>
    </Section>
  );
}

const KEY_ANSWER: Record<ModelKeyCheck, { tone: "suggestion" | "alert"; text: string }> = {
  [ModelKeyCheck.ok]: { tone: "suggestion", text: "Saved. The house uses it from the next message." },
  [ModelKeyCheck.refused]: { tone: "alert", text: "The AI provider refused that key, so nothing changed. Check you copied all of it." },
  [ModelKeyCheck.rejected]: { tone: "alert", text: "The AI provider says that account has no credit left, so nothing changed. Add some, then try again." },
  [ModelKeyCheck.unreachable]: { tone: "alert", text: "Couldn't reach the AI provider to try that key, so nothing changed. Try again in a minute." },
};

const KEY_FROM: Record<ModelProvider, string> = {
  [ModelProvider.anthropic]: "From console.anthropic.com.",
  [ModelProvider.openai]: "From platform.openai.com.",
  [ModelProvider.practice]: "From the AI provider's console.",
};

/** What went wrong when the house couldn't even try the key: too many tries, or no answer at all. */
const keyFailure = (error: { data?: { code: string } | null | undefined } | null) =>
  error === null ? null : error.data?.code === "TOO_MANY_REQUESTS" ? "That's a lot of keys tried in the last hour. Wait a while, then try again." : "Couldn't save that, so nothing changed. Try again.";

const keyWho = (key: ModelKeyView) =>
  `${key.changedBy === null ? "" : `, put in by ${key.changedBy}`}${key.changedAt === null ? "" : ` on ${new Date(key.changedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}`}`;

const keyLine = (key: ModelKeyView) => {
  if (key.source === ModelKeySource.server) return "Using the key set on the server.";
  if (key.source === ModelKeySource.unreadable) return `The key ending ${key.last4 ?? "????"}${keyWho(key)}, can't be read any more, so the server's key is in use. Put it in again.`;
  return `Using the key ending ${key.last4 ?? "????"}${keyWho(key)}.`;
};

/** PLT-12: replace the house's AI provider key from here, with no server access. It is never shown again. */
function ModelKey({ modelKey }: { modelKey: ModelKeyView }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [key, setKey] = useState("");
  const save = useMutation(
    trpc.setModelKey.mutationOptions({
      onSuccess: async ({ result }) => {
        // A key that didn't work stays in the box to be corrected; a kept one is never shown again.
        if (result !== ModelKeyCheck.ok) return;
        setKey("");
        await queryClient.invalidateQueries();
      },
    }),
  );
  const answer = save.data === undefined ? null : KEY_ANSWER[save.data.result];
  const failure = keyFailure(save.error);
  return (
    <Section label="The house's AI key">
      <Card>
        <Text>{keyLine(modelKey)}</Text>
        {modelKey.canChange ? (
          <Form label="Replace the house's AI key" onSubmit={() => save.mutate({ key })}>
            <Field label="New key" hint={`${KEY_FROM[modelKey.provider]} It's tried first, kept encrypted and never shown again`}>
              <TextInput label="New key" type="password" value={key} onChange={setKey} autoComplete="off" name="model-key" />
            </Field>
            <Button type="submit" variant="primary" disabled={key.trim().length < 8 || save.isPending}>
              {save.isPending ? "Trying it…" : "Try and save"}
            </Button>
            {answer === null ? null : <Text tone={answer.tone}>{answer.text}</Text>}
            {save.data === undefined || save.data.said === null ? null : (
              <Text tone="muted" small>
                The AI provider said: {save.data.said}
              </Text>
            )}
            {failure === null ? null : <Text tone="alert">{failure}</Text>}
          </Form>
        ) : (
          <Text tone="muted" small>
            Only an adult can change it.
          </Text>
        )}
      </Card>
    </Section>
  );
}

export function SettingsScreen() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const refresh = { onSuccess: () => queryClient.invalidateQueries() };
  const settings = useQuery(trpc.settings.queryOptions());
  const me = useQuery(trpc.me.queryOptions());
  const update = useMutation(trpc.updateMySettings.mutationOptions(refresh));
  const household = useMutation(trpc.updateHousehold.mutationOptions(refresh));
  const addIdea = useMutation(trpc.addWellbeingIdea.mutationOptions(refresh));
  const removeIdea = useMutation(trpc.removeWellbeingIdea.mutationOptions(refresh));
  const [idea, setIdea] = useState("");
  const data = settings.data;
  if (data === undefined) {
    return (
      <Page label="Settings">
        <Header title="Settings" nav={navFor("/settings")} />
      </Page>
    );
  }
  const mine = data.me;
  const channelOptions = Object.values(DeliveryChannel).map((c) => ({ value: c, label: DeliveryChannelLabel[c] }));
  return (
    <Page label="Settings">
      <Header title="Settings" line={me.data === undefined ? "" : `For ${me.data.name}`} nav={navFor("/settings")} />
      <Grid3>
        <Stack>
          <Section label="Messages">
            <Card>
              <Field label="Messages a day" hint="Anything over this waits for the morning screen">
                <Stepper label="messages a day" value={mine.dailyMessageBudget} min={0} max={20} onChange={(n) => update.mutate({ dailyMessageBudget: n })} />
              </Field>
              <Field label="Quiet from">
                <Stepper label="quiet hours start" value={mine.quietStartHour} min={0} max={23} format={hour} onChange={(n) => update.mutate({ quietStartHour: n })} />
              </Field>
              <Field label="Quiet until">
                <Stepper label="quiet hours end" value={mine.quietEndHour} min={0} max={23} format={hour} onChange={(n) => update.mutate({ quietEndHour: n })} />
              </Field>
            </Card>
          </Section>
          <Section label="Where things go">
            <Card>
              {Object.values(Urgency).map((u) => (
                <Field key={u} label={UrgencyLabel[u]}>
                  <Segmented label={`Channel for ${UrgencyLabel[u]}`} value={mine.routing[u] ?? DeliveryChannel.screen} options={channelOptions} onChange={(c) => update.mutate({ routing: { ...mine.routing, [u]: c } })} />
                </Field>
              ))}
            </Card>
          </Section>
          <ModelKey modelKey={data.modelKey} />
          <Section label="Privacy">
            <Card>
              <Field label="Keep messages for 30 days" hint="To fix problems. Turn off and nothing is kept">
                <Toggle label="Keep messages for 30 days" checked={data.household.retainMessages} onChange={(v) => household.mutate({ retainMessages: v })} />
              </Field>
            </Card>
          </Section>
        </Stack>
        <Stack>
          <Section label="Heavy days">
            <Card>
              <Field label="Notice heavy days" hint="Only from what the app already knows">
                <Toggle label="Notice heavy days" checked={mine.wellbeingEnabled} onChange={(v) => update.mutate({ wellbeingEnabled: v })} />
              </Field>
              {me.data?.healthOwner === true ? (
                <Field label="Count my health tracking">
                  <Toggle label="Count my health tracking" checked={mine.healthInScore} onChange={(v) => update.mutate({ healthInScore: v })} />
                </Field>
              ) : null}
            </Card>
            {data.wellbeing.enabled && data.wellbeing.recent.length > 0 ? (
              <Table
                label="What went into the score"
                head={["Day", "Score", "Made from"]}
                rows={data.wellbeing.recent.map((s) => [s.date, `${s.score}${s.heavy ? " · heavy" : ""}`, s.factors.map((f) => `${WellbeingFactorLabel[f.factor]}: ${f.value} (+${f.points})`).join("; ")])}
              />
            ) : null}
          </Section>
          <Section label="Small things that help">
            <ListCard label="Small things that help">
              {data.ideas.map((i) => (
                <BacklogRow key={i.id} title={i.text} meta="">
                  <Button variant="ghost" onClick={() => removeIdea.mutate({ id: i.id })}>
                    Remove
                  </Button>
                </BacklogRow>
              ))}
            </ListCard>
            <Form
              label="Add a small thing"
              onSubmit={() => {
                if (idea.trim() === "") return;
                addIdea.mutate({ text: idea.trim() });
                setIdea("");
              }}
            >
              <Row>
                <TextInput label="A small thing that helps" value={idea} onChange={setIdea} placeholder="A walk, an early night…" />
                <Button type="submit" variant="secondary">
                  Add
                </Button>
              </Row>
            </Form>
          </Section>
          {me.data?.healthOwner === true ? <HealthEntry /> : null}
        </Stack>
        <Stack>
          <Section label="What it has learned">
            <ListCard label="What it has learned">
              {data.learned.map((s) => (
                <Learned key={`${s.kind}:${s.id}`} sentence={s} />
              ))}
            </ListCard>
            {data.learned.length === 0 ? <Text tone="muted">Nothing yet. It learns from what you mark done and dismiss.</Text> : null}
          </Section>
          <Section label="House rules">
            <ListCard label="House rules">
              {data.rules.map((r) => (
                <BacklogRow key={r.id} title={ruleSentence(r)} meta="Written by one of you; the app only reads it" />
              ))}
            </ListCard>
          </Section>
        </Stack>
      </Grid3>
    </Page>
  );
}
