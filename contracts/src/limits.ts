/**
 * CODE-13/14/15: every limit the system imposes, in one place, each with the reason
 * that justifies it. A limit at a call site must read `Limits.<name>.value` and carry an
 * adjacent `// limit: <name>` comment; the custom oxlint rule rejects anything else.
 */
export const LimitReason = {
  /** OWASP Top 10 for LLM Applications 2025 — LLM10: Unbounded Consumption. */
  OWASP_LLM10: "https://genai.owasp.org/llmrisk/llm102025-unbounded-consumption/",
  /** OWASP Top 10 for LLM Applications 2025 — LLM01: Prompt Injection. */
  OWASP_LLM01: "https://genai.owasp.org/llmrisk/llm01-prompt-injection/",
  /** OWASP Top 10 for LLM Applications 2025 — LLM06: Excessive Agency. */
  OWASP_LLM06: "https://genai.owasp.org/llmrisk/llm062025-excessive-agency/",
  /** OWASP API Security Top 10 2023 — API4: Unrestricted Resource Consumption. */
  OWASP_API4: "https://owasp.org/API-Security/editions/2023/en/0xa4-unrestricted-resource-consumption/",
  /** A provider's documented hard limit (link in `note`). */
  PROVIDER_HARD_LIMIT: "provider documentation",
  /** A line in VERIFICATIONS.md (ID in `note`). */
  VERIFICATION: "VERIFICATIONS.md",
} as const;
export type LimitReason = keyof typeof LimitReason;

type Limit = { readonly value: number; readonly reason: LimitReason; readonly note: string };

export const Limits = {
  modelKeyChars: { value: 512, reason: "OWASP_API4", note: "PLT-12: a pasted AI provider key. Anthropic and OpenAI keys are under 200 characters, so anything longer isn't one." },
  modelKeyCheckTokens: { value: 16, reason: "PROVIDER_HARD_LIMIT", note: "PLT-12: trying a new key asks the model for a few tokens: enough to prove the provider takes the key, at almost no cost. OpenAI's Responses API refuses max_output_tokens under 16 (a 400), so 16, not 1." },
  chatHistoryChars: { value: 60_000, reason: "OWASP_LLM10", note: "MOM-10: today's chat sent with each message, oldest dropped first past this (about 15,000 tokens). A whole day of ordinary chat is far under it; it only stops a runaway day from costing more on every message." },
  modelKeyChecksPerHour: { value: 10, reason: "OWASP_API4", note: "PLT-12: each try of a new key is a real provider call, so one person gets ten an hour: plenty to fix a mistyped key, too few to run up calls from a stolen session." },
  maxPhotoBytes: { value: 5 * 1024 * 1024, reason: "PROVIDER_HARD_LIMIT", note: "RTN-1: one photo sent from the app to be read. Anthropic refuses an image over 5 MB (https://docs.claude.com/en/docs/build-with-claude/vision); the app shrinks a phone photo to well under that first." },
  remindersListed: { value: 20, reason: "OWASP_LLM10", note: "CAP-10: reminders listed with each message, numbered, so a change or cancel can name one. A household has a handful coming up; twenty bounds what every message costs." },
  inView: { value: 40, reason: "OWASP_LLM10", note: "GT-4: the things listed In view with each message, numbered, so a tool can name one: the adults, contacts, reminders, routines waiting, lists and what the message is about. A household has a few dozen at most; forty bounds what every message costs." },
  routinesPerMessage: { value: 12, reason: "OWASP_LLM06", note: "RTN-1: routines one message (or one photo of a plan) can draft; a week's training plan is a handful, so twelve bounds what one message can write." },
  sessionsPlacedAtOnce: { value: 200, reason: "OWASP_API4", note: "RTN-3: routine sessions one week's placing can write at once. A household's routines are a handful at up to seven a week each, so two hundred bounds what one call can write without ever being reached." },
  photoMaxEdgePx: { value: 1568, reason: "PROVIDER_HARD_LIMIT", note: "RTN-1: the app shrinks a photo's long edge to this before sending; Anthropic scales anything larger down to about this anyway (https://docs.claude.com/en/docs/build-with-claude/vision), so sending more only costs upload time." },
  photoHoldMs: { value: 600_000, reason: "OWASP_API4", note: "RTN-1 / RTN-2: how long a photo's bytes are held in memory for its job. A job reads it within seconds; one whose job never ran is dropped after ten minutes so photos can't pile up in memory." },
  photosHeld: { value: 8, reason: "OWASP_API4", note: "RTN-1 / RTN-2: photos held in memory at once, at most 5 MB each; two people sending a few at a time fit, and the oldest goes first past this." },
  maxInboundTextChars: { value: 4000, reason: "OWASP_LLM10", note: "An inbound message is a thought, not a document; bounds prompt size per message." },
  agentMaxSteps: { value: 6, reason: "OWASP_LLM06", note: "Bounds how many tool calls one job can make (excessive agency, unbounded consumption)." },
  replyMaxSentences: { value: 3, reason: "VERIFICATION", note: "MOM-9: never more than three sentences unless you ask for more." },
  notNowParkThreshold: { value: 3, reason: "VERIFICATION", note: "CAP-5: \"not now\" three times moves an item to Parked." },
  backlogOffersPerDay: { value: 1, reason: "VERIFICATION", note: "PRO-6: at most one backlog item a day." },
  defaultDailyMessageBudget: { value: 3, reason: "VERIFICATION", note: "PRO-7: three messages a day to start." },
  routineDaysAhead: { value: 28, reason: "VERIFICATION", note: "RTN-3: routine sessions are placed for the next four weeks, rolling on each morning." },
  defaultQuietStartHour: { value: 21, reason: "VERIFICATION", note: "PRO-7: quiet hours 9pm to 7am to start." },
  defaultQuietEndHour: { value: 7, reason: "VERIFICATION", note: "PRO-7: quiet hours 9pm to 7am to start." },
  messageRetentionDays: { value: 30, reason: "VERIFICATION", note: "PRV-5: messages are kept for 30 days." },
  questionsPerDay: { value: 1, reason: "VERIFICATION", note: "LRN-3: at most one question a day for the whole house." },
  wellbeingMessagesPerWeek: { value: 2, reason: "VERIFICATION", note: "WB-5: at most twice a week." },
  wellbeingMuteDays: { value: 30, reason: "VERIFICATION", note: "WB-5: \"not helpful\" stops them for a month." },
  wellbeingHeavyStreak: { value: 3, reason: "VERIFICATION", note: "WB-2: three heavy days in a row." },
  shoppingMaxOptions: { value: 3, reason: "VERIFICATION", note: "AUT-3: two or three options to tap." },
  sitterWarnDays: { value: 7, reason: "VERIFICATION", note: "PRO-1: a warning appears a week before." },
  sitterRemindDays: { value: 5, reason: "VERIFICATION", note: "PRO-1: a reminder five days before." },
  washingDryHours: { value: 3, reason: "VERIFICATION", note: "PRO-4: dry for three hours or more." },
  learningTimingWindowDays: { value: 14, reason: "VERIFICATION", note: "LRN-5: evening ones stop within two weeks." },
  learningTimingMinSamples: { value: 3, reason: "VERIFICATION", note: "LRN-5: dismissals in a day part before it is avoided (the smallest pattern that fits in two weeks)." },
  liveUpdateBudgetMs: { value: 2000, reason: "VERIFICATION", note: "MOM-3 / CH-10: other screens show a change within two seconds." },
  captureBudgetMs: { value: 5000, reason: "VERIFICATION", note: "CAP-1: appears for both of us within five seconds." },
  shoppingBudgetMs: { value: 600_000, reason: "VERIFICATION", note: "AUT-1: within ten minutes it is in our supermarket basket." },
  undoWindowMs: { value: 5000, reason: "VERIFICATION", note: "PRV-1 / HOU-158: a person's own delete can be taken back for a few seconds before it is sent; five is the usual undo-toast length." },
  deployWaitMs: { value: 60_000, reason: "VERIFICATION", note: "HOME-6 / HOU-154 / HOU-166: an open screen picks up a deploy by its next minute check at the latest (web/src/data/live.ts). The deploy journey waits no longer than that for a server to start or stop or a screen to reload, then fails, so a hang can't run into FB-2's time budget and leave its server behind." },
  weatherAttempts: { value: 3, reason: "OWASP_API4", note: "HOU-170: tries at the weather service per plan before it plans without a fresh forecast. A 5xx or timeout is usually gone within a second or two; a longer outage is the next timer's to pick up, not this plan's to wait for." },
  weatherRetryDelayMs: { value: 500, reason: "OWASP_API4", note: "HOU-170: the wait before the second try, doubled before the third, so a plan waits at most 1.5 s (plus timeouts) on a weather outage." },
  calendarWriteTimeoutMs: { value: 20_000, reason: "OWASP_API4", note: "RTN-4: one call to Google to add a session to a calendar; Google answers in well under a second, so twenty means it is stuck, and the next hour's run tries again. It runs after the plan, so it never holds one up." },
  googleTokenTimeoutMs: { value: 20_000, reason: "OWASP_API4", note: "RTN-4 / HOME-1: one refresh of the house's Google access token, before any calendar read or write; Google answers in well under a second, so a hung refresh can't hold a timer's run." },
  weatherTimeoutMs: { value: 5000, reason: "OWASP_API4", note: "HOU-170: one weather request; Open-Meteo answers in well under a second, so five means it is down, and a hung request can't hold a plan." },
  weatherDownForMs: { value: 60_000, reason: "OWASP_API4", note: "HOU-170: once the weather service has failed its retries, later forecasts within this minute get one try and no retry, so a morning plan's four reads don't each wait out the backoff." },
  replanRetries: { value: 3, reason: "OWASP_API4", note: "HOU-170: a re-plan a job asked for that failed is tried again this many times, in the background, before the hourly timer is left to do it." },
  replanRetryDelayMs: { value: 600_000, reason: "OWASP_API4", note: "HOU-170: ten minutes between those tries, long enough for a short outage to pass, and the three fit inside the hour before the hourly refresh re-plans today anyway." },
  calendarRefreshMs: { value: 60_000, reason: "VERIFICATION", note: "HOME-1: updates within a minute of a calendar change." },
  inboundEmailMaxBytes: { value: 5 * 1024 * 1024, reason: "OWASP_API4", note: "HOU-150: the mail receiver holds a whole message in memory to check and parse it; order confirmations are well under 1 MB, and four at 5 MB fit its 128 MB cap." },
  inboundEmailMaxClients: { value: 4, reason: "OWASP_API4", note: "HOU-150: SMTP sessions at once. Two people forward a few orders a week; more than four at once is a flood, refused before it can fill the receiver's memory." },
  inboundEmailClientsPerAddress: { value: 2, reason: "OWASP_API4", note: "HOU-150: SMTP sessions at once from one address, so one sender can't hold every seat (Gmail delivers one message per connection)." },
  inboundEmailSessionMs: { value: 600_000, reason: "OWASP_API4", note: "HOU-150: an SMTP session is closed after ten minutes however busy it keeps itself, so NOOPs can't hold a seat for ever." },
  inboundEmailMessagesPerSession: { value: 10, reason: "OWASP_API4", note: "HOU-150: messages in one SMTP session; a forward is one message, so ten is generous and bounds what one connection can make the receiver check." },
  inboundEmailMaxSignatures: { value: 10, reason: "OWASP_API4", note: "HOU-150: DKIM and ARC headers one message may carry before it is dropped unchecked; each costs a DNS lookup and a body hash, and a real forward has about five." },
  inboundEmailCheckMs: { value: 30_000, reason: "OWASP_API4", note: "HOU-150: one message's SPF, DKIM and ARC checks and parse; past this the receiver answers 451 and moves on, so a slow DNS server can't stall the queue." },
  inboundEmailSocketMs: { value: 60_000, reason: "OWASP_API4", note: "HOU-150: an idle SMTP session is closed after a minute (RFC 5321 4.5.3.2 asks a sender to wait minutes, a receiver need not), so slow clients cannot hold the four seats." },
  inboundEmailWebhookMs: { value: 10_000, reason: "OWASP_API4", note: "HOU-150: the receiver waits this long for the app to take an email, then answers 451 so the sending server tries again later." },
  domainPoolMax: { value: 2, reason: "OWASP_API4", note: "HOU-163: connections one domain's Postgres pool may hold (pg's default is 10). A request or job step runs a domain's queries one after another and the house has two people, so 2 leaves room for one overlap. Eleven domains at 2 plus DBOS keep the real house near 30 connections on its 2-core box; a domain's pool never holds more than a request can use." },
  dbosPoolMax: { value: 4, reason: "OWASP_API4", note: "HOU-163: DBOS's system-database pool (its default is 10). DBOS gives half to polling reads (getResult) and the rest to status writes and recovery; the house starts a handful of workflows a day and uses no queues." },
  poolIdleMs: { value: 1000, reason: "OWASP_API4", note: "HOU-163: an idle domain connection is closed after a second (pg's default is ten). Most connections pnpm check held at its peak were idle ones left by an earlier burst; reopening one costs a few milliseconds on the same box, which the house never notices." },
  reviewMaxSteps: { value: 30, reason: "OWASP_LLM06", note: "HOU-151: model calls (read-only tool rounds) one review stage may make; the last one has no tools and must answer." },
  reviewMaxOutputTokens: { value: 32_000, reason: "OWASP_LLM10", note: "HOU-151: output (thinking included) per model call in a review stage." },
  reviewMaxStageTokens: { value: 1_000_000, reason: "OWASP_LLM10", note: "HOU-151: tokens (input, cached or not, plus output) one review stage may spend before it must answer; about $4 at Opus 5.5's uncached rate, far less cached." },
  reviewMaxDiffChars: { value: 400_000, reason: "OWASP_LLM10", note: "HOU-151: the reviewed diff (lockfile, evidence and design excluded); a bigger PR fails the review and should be split." },
  reviewMaxReadChars: { value: 40_000, reason: "OWASP_LLM10", note: "HOU-151: what one read-only tool call returns to the reviewer." },
  reviewMaxTextChars: { value: 4000, reason: "OWASP_LLM10", note: "HOU-151: one field of a finding (summary, failure scenario, reason), and so one comment's size." },
  reviewMaxFindings: { value: 10, reason: "OWASP_LLM10", note: "HOU-151: findings one stage may raise per run, which bounds the comments one push can post." },
  reviewStateTextChars: { value: 500, reason: "PROVIDER_HARD_LIMIT", note: "HOU-151: a finding's text as the summary comment's state keeps it (the full text is on its own comment), so the state of every open finding fits GitHub's 65,536-character comment." },
  reviewJobMinutes: { value: 20, reason: "OWASP_LLM10", note: "HOU-151: the review job's timeout-minutes in .github/workflows/agent-review.yml." },
  reviewMaxCommentChars: { value: 65_000, reason: "PROVIDER_HARD_LIMIT", note: "GitHub rejects a comment body over 65,536 characters (https://docs.github.com/en/rest/issues/comments); the summary drops its oldest settled findings to fit." },
} as const satisfies Record<string, Limit>;
export type LimitName = keyof typeof Limits;
