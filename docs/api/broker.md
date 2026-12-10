# Broker and receipts

The broker is the one door an action with an outside effect goes through (North Star
chapter 11). `BrokerService.perform(action, act)` in `apps/api/src/broker/` does three things:

1. **Pause.** While ZIBBY is paused (`AutopilotService.isPaused()`), an action whose `actor`
   is `zibby` is refused: a `refused` receipt is written, `BrokerRefusedError` is thrown and
   `act` never runs. An action with `actor: "operator"` (the operator acting in person, behind
   the operator token) is not stopped by the pause.
2. **Intent receipt first.** An `intent` receipt is appended before `act` runs. If it cannot be
   written, the action is refused: no receipt, no action.
3. **Result receipt.** After `act`, a `done` or `failed` receipt with the same `actionId`
   follows. `describe(result)` may refine `target` and `undo` once the outcome is known (the
   PR url, a concrete undo recipe). The action already happened, so a failure to write this
   receipt is only logged; the chain then shows an intent without a result.

`BrokerModule` is `@Global`; inject `BrokerService` where the outside effect is performed, not
in its callers.

## What goes through it

| Verb           | Where                                                                                                           | Actor                                                                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `pr.open`      | `WorkspaceService.openPr` (push + `gh pr create` / `glab mr create`)                                            | `zibby`                                                                                                                               |
| `git.push`     | `WorkspaceService.pushRebased` (force-with-lease), `WorkspaceService.pushFastForward`                           | `zibby`                                                                                                                               |
| `pr.merge`     | `ProjectPrService.merge` (GitHub and GitLab)                                                                    | caller's `actor`: goal merge grant `zibby` (mandate `goal:<id>`); the projects merge route `zibby` (it is not operator-token guarded) |
| `message.send` | `ChannelTriageFlowService.sendReply`                                                                            | auto-reply `zibby`; send after an approval click `operator` (an Autopilot approval is `zibby`)                                        |
| `message.send` | `GoalMessageService.send` (Slack DM)                                                                            | goal auto-send `zibby`; send after an approval click `operator` (Autopilot approval `zibby`)                                          |
| `pr.comment`   | `InboxPrThreadsService.comment` (goal PR message)                                                               | `zibby` (goal mandate), or the caller's actor                                                                                         |
| `pr.comment`   | `InboxPrThreadsService.reply` / `requestReview` (operator click, token guarded)                                 | `operator`                                                                                                                            |
| `pr.comment`   | `InboxAddressCommentsService.postFollowUp` (replies, resolves, description, review requests; GitHub and GitLab) | `operator` after an approval click, `zibby` after an Autopilot approval or via the gate path                                          |
| `pr.review`    | `InboxPrThreadsService.submitReview` (operator click)                                                           | `operator`                                                                                                                            |
| `pr.review`    | `InboxReviewService.post` (approved ZIBBY review)                                                               | `operator` after an approval click, `zibby` after an Autopilot approval                                                               |

`BrokerRefusedError` means nothing was done; callers that soft-fail today (`openPr`) end as
"nothing pushed", the others surface it as their usual failure note.

## What it does not do yet

- It does not re-evaluate the gate or the budget; callers are gated upstream (approvals,
  autonomy levels).
- Agent runs still hold their own `git` / `gh` / `glab` credentials and act through their own
  shell, behind the run approval hook (`docs/api/runner.md`). Their pushes get no receipt.
- `undo` is a recipe for the operator. ZIBBY never executes it.

## Receipts

`<data>/receipts/<YYYY-MM>.jsonl` (`RECEIPTS_DIR` overrides the dir), one JSON receipt per
line, append-only. Schema: `ReceiptSchema` in `libs/contracts/src/receipts/receipt.schema.ts`
(`seq`, `at`, `actionId`, `phase`, `verb`, `target`, `summary`, `actor`, `origin`, `mandate`,
`error`, `undo`, `prevHash`, `hash`).

The receipts form one hash chain across the month files: `hash` is the sha256 of `prevHash`,
a newline and the JSON of the receipt without `hash`, as stored. The first receipt's
`prevHash` is 64 zeros. Editing or removing a receipt breaks every later one. A torn last line
(a crash mid-write) is skipped and counted as garbage; it cannot hide a missing receipt,
because `seq` has no gaps.

The chain detects a silent rewrite, it does not prevent one: the files belong to the same OS
user as the agents. Keeping a copy of the latest hash elsewhere (the vault, a remote) is what
makes a full rewrite visible.

## Endpoints

| Method | Path                   | Description                                               |
| ------ | ---------------------- | --------------------------------------------------------- |
| GET    | `/api/receipts`        | Receipts, newest first (`limit`, default 100, max 500)    |
| GET    | `/api/receipts/verify` | Walks the chain: `{ ok, count, garbageLines, brokenAt? }` |

There is no write endpoint; only the broker appends.
