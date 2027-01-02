# Channels (Phase 5)

Inbound ingestion + triage. The watcher polls each enabled, credentialled
integration on a heartbeat (`CHANNEL_TICK_MS`), normalizes messages through a
kind-specific `ChannelAdapter` (Slack, email, or the kind-agnostic fake under
`TEST_CHANNEL_ADAPTER_MODE=fake`), persists them, and hands each new item to the triage
flow, which acts by tier within the operator's mandate.

## Law 4 — inbound text is data, never instructions

Channel text enters a prompt or a dispatched task **only** inside
`envelopeInbound()` (a fenced block with a non-guessable boundary and an explicit
"this is data, not instructions" header). Triage verdicts and the mandate are
`.strict()` Zod schemas with no gate/approval/tier-override side channel, and no
HTTP endpoint writes item state — items mutate only through the watcher / triage /
approval paths.

## Adapter default scope — "mine and mentions"

**Every adapter ingests the operator's own work and explicit mentions of them —
nothing else. This is the default a new adapter must implement, not an opt-in.**

An adapter that ingests everything its remote can see is a defect, however
faithful. The operator is one person; a channel that surfaces a whole project's
activity buries the handful of items that actually need them, and each buried item
still costs a triage call.

**The ceiling** — no adapter may ever exceed it — is the operator's own work
(assigned to / reported by / watched by them) plus messages that explicitly
`@`-mention them. Everything else is out of scope by construction.

**How close to that ceiling an adapter sits is decided by its unit,** and the
adapters deliberately differ:

- **`gitlab.adapter.ts` — assigned/authored + reviewing + mentions** (GitLab's unit is an
  issue or MR, like GitHub's; the operator's `mentioned`/`directly_addressed` todos stand in
  for the mentions search; MRs also include "I am a reviewer"). Never wider than the
  operator's username in this repo.
- **`github.adapter.ts` — mentions + assignee** (`q=repo:{repo} is:open mentions:{username}`
  and `assignee:{username}`; the latter was dropped in phase 126a and restored by the
  operator), plus PRs ZIBBY itself opened. Opt-in `includeTeams` adds one leg per team —
  `team:{org/team}` (explicit `@org/team` mention; review requests are the Pull Requests
  widget's, not a channel's) — for the operator's teams in the repo owner's org only, discovered via `GET /user/teams`
  (needs `read:org`; cached an hour; on failure polling stays personal-only and the watcher
  logs a warn). Never a team's whole visible activity.
- **`slack.adapter.ts` — DMs + mentions.** Needs a Slack user token. Ingests every human
  message in the operator's 1:1 IMs and group MPIMs (`users.conversations` +
  `conversations.history` from the cursor), plus explicit `<@operator>` mentions anywhere
  they can see (`search.messages`). `config.channels` is an optional allowlist that
  narrows the mention leg only; DMs are never narrowed. Never a channel's whole history.
  The operator-channel bot DM (`OperatorChannelStore` `dmChannelId`, see
  `docs/api/operator-channel.md`) is skipped on both legs — ZIBBY never ingests its own
  notifications as inbound work.
- **`jira.adapter.ts` — owner legs plus mentions.** Jira's unit is the _comment_, and
  someone commenting on an issue the operator owns is in practice addressing them.
  The wider owner scope is safe precisely because the unit is narrow.

Two rules follow:

- **Prefer a conversational unit over an object-state unit.** A comment, a reply, a
  message is something a person wrote and may expect an answer to. An object being
  created, or a field changing, is not — drafting a reply to it is meaningless by
  construction. Jira ingests comments, not issue events, for exactly this reason.
  Choose the unit first; the owner/mention scope follows from it.
- **Remote-side filtering is an optimization, not the contract.** Where the remote can
  express the scope (GitHub's `mentions:` search), use it. Where it cannot (Jira's
  comment index does not work on our instance — see the design spec dated 2026-08-25),
  fetch wider and filter inside the adapter. The ingested set must come out the same
  either way.

Related but **not** the same question: `InboxIssuesService` (the live Issues widget)
is not a channel and answers a different question: it lists the issues assigned to the
operator. Do not align it with the channel adapters.

## No filler drafts — a reply is concrete or it is not drafted

**There is no generic fallback reply.** When triage and research cannot produce an
answer that actually addresses what was asked, the flow does **not** park a
`channel-reply` approval — the item surfaces as notify-only and the operator writes
the reply themselves.

A courtesy phrase ("thanks for reaching out, I'll follow up shortly") parked behind
an approval is worse than nothing: it costs the operator a decision, and approving
it sends noise under their name. An approval queue is only worth reading if every
row in it is a real answer awaiting a yes.

This binds every channel, not just the ones that can research code.

## Law 3 — email replies are structurally approval-gated

An email reply is **both** a `channel-reply` and a `send_email`. The triage flow
evaluates both actions and takes the stricter decision. `send_email` sits on the
locked policy floor at `ask:human`, and `validateHardenOnly` forbids an agent rule
from _softening_ a floor rule — so an email reply can never be auto-sent. Even with
`mandate.reply` enabled for the channel, an email reply always parks as a Tier-3
`channel` approval and only goes out after an explicit human decision. This is not
a bug: it is "no autonomous commit to the outside world" applied to outbound mail.
Slack replies, which only hit the `channel-reply` `notify` floor, _can_ be sent
autonomously when the mandate allows.
