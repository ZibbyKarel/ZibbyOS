# Approval system

## What an Approval is

An `Approval` is a durable record of a decision where ZIBBY needs the
operator's explicit sign-off before continuing. It survives an API restart —
`ApprovalsStorageService` reads it from disk — and so does the run waiting on it: the
mid-run gate hook blocks on a decision file (24 h deadline), not on the API, so the run
stays `awaiting-approval` across a restart and the approval still resolves it (see
[runner.md](./runner.md)).

## Kinds of approval (ApprovalRunKind)

| Kind                  | When it is created                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent`               | A gate rule resolved to `ask` mid-run for an agent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `workflow-stage`      | A gate inside a workflow stage resolved to `ask`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `workflow-output`     | Legacy: nothing produces it now — a `pr` output opens its PR immediately (Tier-2). Kept so a run parked before the change (`parkedReason: "output"`, runId = the workflowRunId) can still be approved (opens the PR) or rejected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `task-output`         | Legacy: nothing produces it now (see `workflow-output`). Kept so a pre-existing parked task gate (runId = the taskId) can still be approved (opens the PR) or rejected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `channel`             | ZIBBY prepared a reply draft to a message (Tier 3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `task`                | A task exceeded its budget cap (`spend-past-cap`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `proposed-task`       | Legacy, read-compat only: the discovery module was deleted (NS2 F0a), so no producer or handler exists; a pre-existing parked one re-parses but approving or rejecting it is a logged no-op.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `jira-issue`          | An outbound Jira-issue create is parked for approval (only when the `jiraIssue` row says `ask`; `allow`/`notify` create at once, `deny` creates nothing) (runId = the create-request id; approving performs the gated POST via the Jira adapter)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `machine`             | An N5a machine action (e.g. renaming files in a named folder) is parked with its dry-run preview (runId = the `MachineActionRecord` id; approving executes the preview exactly once)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `routing-proposal`    | NS2 F10 — the switchboard couldn't tell whose domain an autonomously-released roadmap item belongs to (runId = the parked `RoutingProposal` id; approving releases the item to the parked `pick` as an explicit target, rejecting returns it to the operator). See `docs/api/roadmap.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `pr-review`           | Phase 129 P2 — a code review the `code-reviewer` agent prepared for a PR from the inbox (runId = the taskId; `ScheduledTask.prReview` holds repo/number/body; `detail` is the full review as preview). Approving posts it as a GitHub review with the event the operator picked (`reviewEvent` on approve: APPROVE / REQUEST_CHANGES / COMMENT, preselected from `suggestedReviewEvent`; none → COMMENT — ZIBBY never picks one itself); rejecting discards it. See `docs/api/inbox.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `pr-rebase`           | todo-11 — force-push of a PR head the `rebase-resolver` agent rebased (runId = the taskId; `ScheduledTask.prRebase` holds repo/head/base/headSha/worktree; `detail` = title line + the agent's report). Approved on the spot when conflict-free (the Rebase click was the decision); pending Tier-3 when conflicts were resolved or GitHub saw a conflict at the click. Approving pushes with `--force-with-lease`; rejecting discards. See `docs/api/inbox.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `pr-address-comments` | PR inbox redesign — fast-forward push of the commits the `fullstack-developer` agent made to address a PR's unresolved review comments (runId = the taskId; `ScheduledTask.prAddressComments` holds repo/head/headSha/worktree/`fixedSha`; `detail` = title line + the agent's report + "Verified by ZIBBY" HEAD and `git diff --stat`). Approved on the spot when the report's first line is exactly `Addressed: all` (the click decided — Tier-2, reported in the task outcome) — never for a run the PR automation started (`prAddressComments.auto`, todo-16: nobody clicked); otherwise pending Tier-3, risk high. No new commits but non-empty reply drafts → a replies-only approval (no push); no new commits and all drafts empty → the run ends failed. The runner (`InboxAddressCommentsService`) pushes with `WorkspaceService.pushFastForward` — never a force-push, `fixedSha` only; after a successful push it posts the `github-commenter` thread replies listed in `detail`, only to this PR's currently unresolved threads, never resolving one (same tier as the push). Rejecting discards both. See `docs/api/inbox.md`. |
| `pr-fix-ci`           | "Fix CI" — fast-forward push of the commits the `fullstack-developer` agent made to fix a PR's failing CI checks (runId = the taskId; `ScheduledTask.prFixCi` holds repo/head/headSha/worktree/`fixedSha`/`ownPr`; `detail` = title line + the agent's report + "Verified by ZIBBY" HEAD and `git diff --stat`). Approved on the spot only when the report's first line is exactly `Fixed: all` AND the PR is the operator's own (the click decided — Tier-2, risk medium); every other first line (incl. `Fixed: not code`) and any colleague's PR is pending Tier-3, risk high. No new commits → the run ends failed. The runner (`InboxFixCiService`) pushes `fixedSha` with `WorkspaceService.pushFastForward` — never a force-push. Rejecting discards. See `docs/api/inbox.md`.                                                                                                                                                                                                                                                                                                                                                        |
| `pr-ci-rerun`         | CI auto-fix — re-run the failed GitHub Actions jobs of the operator's own PR after `pr-ci-triage` called the failure flaky/infra (runId = the triage taskId; action `github.actions.rerun`, or `gitlab.pipeline.retry` on a GitLab project (retries the head pipeline), risk low; `ScheduledTask.prCiTriage` holds the verdict; `detail` = verdict + triage report). Autonomy on: the rerun happens without an approval. Approving POSTs `rerun-failed-jobs` once (claimed atomically); rejecting discards. See `docs/api/inbox.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `chat`                | A risky tool call an opencode chat turn is HOLDING (runId = `<conversationId>/<hash16>`; `detail` = enriched JSON whose `preview.cmd` is the full raw command; action = the most severe intent, `risk` high when any intent is high risk). Shown as an inline `approval` card in the chat. No runner: the chat plugin polls the record. Approving releases exactly that held call; rejecting, a 300 s expiry or the end of the turn refuses it. Expiry does not depend on polling: `approve` on a `chat` approval older than 300 s records it `rejected` ("Expired: no decision in time.") and returns 409, and the primary instance sweeps expired ones every 60 s. Never auto-approved. See `docs/api/chat.md`.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `goal-message`        | A goal's `message` to a colleague, drafted for the operator (runId = `<goalId>/<instance>/<cycle>/<actionId>`; `detail` = a JSON preview: recipient, Slack DM or PR, full text). Approving sends it once, as the operator, with the edited `messageText` when given; rejecting marks it rejected (a fact for the goal's planner). See `docs/api/goals.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `goal-decision`       | A directional goal's ranked proposal (runId = `<goalId>/<instance>/<cycle>/<n>`, action `goal.decide`; `detail` lists the candidates and, under `auto`, why it fell back). Approving starts the top candidate; `answer` with a candidate id starts that one (the only way to pick); rejecting records it. Never auto-approved. See `docs/api/goals.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `download-batch`      | A batch of file downloads proposed by a run or a remote chat turn (runId = the batch id, action `downloads.start`; `detail` lists name, size and provider per file and the folder, and marks a magnet of unknown size as `name unverified` with its short hash). Approving takes `selectedItemIds` and `destination` and starts those files once; rejecting, or 24 h without a decision, cancels the batch. Never auto-approved. The operator's own adds (the downloads page, an interactive chat turn) skip the wait: they leave one record that is `approved` from the start (see below). See `docs/api/downloads.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `self-api-edit`       | A create, recipe body edit or delete the chat prepared (runId = the proposal id, action `<router>.<route>`; `detail` holds the full new body, or what is deleted and what refers to it). Approving applies it once unless the entity changed meanwhile. Never auto-approved. See `docs/api/chat.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

> This table predates several kinds (`agent-proposal`, `comms-graduation`,
> `automation-dispatch`, `review-rule`; the legacy `handoff-proposal` still parses read-only); `ApprovalRunKindSchema` in
> `libs/contracts/src/approvals/approval.schema.ts` is the complete list.

### Approvals are binary — there is no pick-one-of-N

Every kind resolves through `approve` / `reject`; `ApprovalsService` has no
multiple-choice primitive. (`gates/gate.schema.ts`'s `DecisionSchema` does contain an
`"ask"`, but that is a policy evaluator's verdict, not a decision surface.) A kind that
_wants_ to ask "which of these?" must therefore narrow itself to one yes/no and carry the
alternatives as information — `routing-proposal` names both candidate departments in its
`detail` string while approving only ever means "release to the winner". Rejecting is the
escape hatch back to the operator, whose own re-entry (an explicit target) is a hard
override. (`answer` is not a third outcome: it is an approve that also stores the
operator's free-text answer, and only for an `operator.question` or a `goal-decision` (the answer is a candidate id) — see _Agent
questions_ below.)

## Lifecycle

```
pending → approved
        → rejected
```

Once decided, an Approval never changes.

## Approval schema

**File:** `libs/contracts/src/approvals/approval.schema.ts`

```typescript
interface Approval {
  id: string;
  runId: string; // correlates back to the paused run/record
  kind: ApprovalRunKind;
  skill: string; // the acting agent/skill name
  action: string; // the intent (e.g. "git.push", "spend-past-cap")
  detail: string; // human-readable description
  risk: "low" | "medium" | "high";
  status: "pending" | "approved" | "rejected" | "revised";
  requestedAt: string; // ISO datetime
  decidedAt?: string; // ISO datetime
  department?: DepartmentId; // NS2 F3c — the acting unit's owning department
  sourceUrl?: string; // Phase 127 — link to the item's origin (Jira/GitHub/Slack)
  reason?: string; // ZB-08/O-12 — operator note on a rejection; the change request on `revised`
  suggestedReviewEvent?: "APPROVE" | "REQUEST_CHANGES" | "COMMENT"; // todo-10 — PR-review sign-off only: findings → REQUEST_CHANGES, none → APPROVE
  reviewEvent?: "APPROVE" | "REQUEST_CHANGES" | "COMMENT"; // todo-10 — the operator's pick on approve; absent → COMMENT
  reviewDocument?: string; // PR-review gate only — the operator's edited review text (max 60 000 chars), replaces the agent's artifact on approve
  ownReview?: true; // todo-36 — PR-review sign-off only: the operator discarded ZIBBY's review; reviewDocument (kept even blank) is posted as-is
  messageText?: string; // goal-message only — the operator's edited message text (max 4000 chars), sent instead of the draft
  replies?: { threadId: string; body: string; resolve: boolean }[]; // pr-address-comments only — the operator's edited thread replies, sent in the approve body and handed to the runner
}
```

There is no client-settable "how to resolve" field — routing a decision back to
the paused work is entirely the concern of the runner that registered for that
`kind` (see `ResumableRunner` below).

`department` (NS2 F3c) is optional and additive: it is stamped at
`requestApproval` time by the RUN-PATH callers only — the workflow runner from
`workflow.department`, the agent runner from the first entry of `agent.departments` (absent
for the synthetic orchestrator). The other call sites (machine, jira-issue,
channel, budget-task, agent-proposal) omit it — a system-owned gate with no
acting unit never invents an owner. It is pure attribution for the queue's
per-department filter and the activity lens; decisions still route by `kind`.

`sourceUrl` (Phase 127) is optional and additive the same way: only the
`channel` run-path caller (`ChannelTriageFlowService.parkForApproval`, the
Tier-3 draft-reply gate) supplies it, copied straight from the originating
`ChannelItem.url` when the item's adapter (Jira/GitHub/Slack) was able to
produce one. Every other kind omits it, and a pre-existing approval re-parses
untouched.

`ApprovalsService.patchSourceUrl(id, sourceUrl)` (Phase 127 follow-up) is a
narrow, lock-guarded exception to "only set at request time": it patches
`sourceUrl` onto an already-pending approval without touching `status` /
`decidedAt`, and is a no-op if the approval was already decided or already has
a `sourceUrl`. It exists solely for `SourceLinkBackfillService` (see
`docs/api/channels.md`) to retroactively link approvals parked before Phase
127 shipped — no other caller should use it.

## ApprovalsService

**File:** `apps/api/src/approvals/approvals.service.ts`

### Runner registry

`ApprovalsService` keeps a runtime map of `ApprovalRunKind → ResumableRunner`.
Every module that can pause a run on the gate registers its own runner at
startup — there is one registration per kind, each pointing at the module that
knows how to resume or cancel that kind of paused work:

```typescript
interface ResumableRunner {
  resume(runId: string, approval?: Approval, checkpointArtifact?: string): Promise<void> | void; // spawn the approved run; `approval` = the decided record (todo-10: PR-review runners read `reviewEvent`); `checkpointArtifact` only for `stage-approval`
  cancel(runId: string): Promise<void> | void; // terminate a rejected run without performing its action (awaited; a throw is logged, not returned)
  revise?(runId: string, note: string): Promise<void> | void; // only `workflow-gate`: re-run the gated step
}
```

Registrations today: `agent` → `AgentRunnerService`, `workflow-stage` /
`workflow-output` → `WorkflowRunnerService`, `task` → `TaskSchedulerService`,
`task-output` → `TaskOutputService`,
`channel` → `ChannelTriageFlowService`, `jira-issue` → `JiraIssueFlowService`,
`machine` → `MachineService`.

### Creating an approval (server-side)

Called by whichever runner is pausing on the gate:

```typescript
approvalsService.requestApproval({
  runId: "...",
  kind: "agent",
  skill: "coder",
  action: "git.push",
  detail: "Push feature/xyz → main",
  risk: "medium",
});
```

Stores JSON at `<data>/approvals/<id>.json` and records an
`approval-requested` activity entry. When the caller supplied `department`,
it is persisted on the approval and stamped best-effort into the activity
entry's `refs.department` (F2c's field), so the activity log's department
lens catches the request line too.

### Runner integration

When a gate rule resolves to `ask`:

1. The owning runner calls `ApprovalsService.requestApproval(...)` → creates a
   pending `Approval`
2. The run/record pauses (e.g. `RunnerCore` moves to status
   `awaiting-approval` — no process is killed)
3. The client polls for the decision
4. The operator calls `POST /api/approvals/:id/approve` or `.../reject`
5. `ApprovalsService` records the decision (`approval-approved` /
   `approval-rejected`) and looks up the registered runner for that `kind`
6. The runner's `resume(runId)` (approve) or `cancel(runId)` (reject) is called and
   awaited, so the HTTP response lands after its effect (todo-17: a rejected PR gate's
   stamp is already `discarded` when the web refetches). A failing `cancel` is logged;
   reject still returns the decided record.
7. Once the runner is done (success or failure), `ApprovalsService.settled()` emits
   `{ approvalId, kind, status }`, pushed on `/api/events` as the `approvals` scope
   (see `docs/api/events.md`), so a decision taken anywhere (autonomy, operator channel)
   refreshes the dashboard after it took effect.

`ApprovalsService.recordOperatorApproval(...)` is the one exception to that flow: it
persists a `download-batch` record that is `approved` from the start (`decidedAt =
requestedAt`, no `decidedBy`, i.e. the operator), records no `approval-requested`
activity and resumes no runner. It is the durable start proof of an operator's own
download add, so a restart's revalidation keeps the batch. Its one caller is
`DownloadApprovalService.add()`, reached only from operator-token routes and from chat
tools of an interactive chat turn; nothing ZIBBY does on its own reaches it.

Rejecting a `workflow-stage` approval stops the whole workflow run: the stage is
killed and the run lands `interrupted` (its finished `stageRuns` are kept). It is not
treated as a failed stage, so no loop retry or escalation re-runs the rejected action.

Deciding an already-decided approval returns `409`
(`ApprovalAlreadyDecidedError`).

## API

```
GET  /api/approvals              list (optional ?status=pending|approved|rejected)
GET  /api/approvals/:id          get one approval
POST /api/approvals/:id/approve  approve (resumes the gated run) — 404 | 409 | 422
                                  body: { reviewEvent?: "APPROVE" | "REQUEST_CHANGES" | "COMMENT", reviewDocument?: string, ownReview?: boolean, replies?: OperatorThreadReply[], messageText?: string, checkpointArtifact?: string }
                                    checkpointArtifact — stage-approval only: the gated phase's produced file as the operator edited it (e.g. unticked `- [ ]` task-list items in the sheet's "Vyber položky" checklist); written over that file before the gate resumes; ignored for other kinds
                                    reviewEvent — todo-10, PR-review sign-off only; absent → COMMENT
                                    reviewDocument — PR-review gate only (approval carries suggestedReviewEvent); non-blank text is stored and written over the review artifact
                                    ownReview — todo-36, PR-review sign-off only: reviewDocument replaces ZIBBY's review even when blank; blank is valid only with reviewEvent APPROVE (else 400)
                                    selectedItemIds, destination — download-batch only: which files to start and where;
                                    a refused choice is a 422 and the approval stays pending
                                    messageText — goal-message only: non-blank text is stored and sent instead of the drafted text
                                    replies ({ threadId, body, resolve }) — pr-address-comments only; replace the parked drafts
POST /api/approvals/:id/reject   reject (terminates the gated run, no action taken) — 404 | 409
                                  body: { reason?: string } — ZB-08/O-12, an optional operator note
                                  shown in the Policy → Approvals history table
POST /api/approvals/:id/revise   request changes on a `stage-approval` workflow checkpoint — 404 | 409
                                  body: { note: string } (required); status → `revised`, the gated
                                  phase re-runs with the note and parks at the same gate again.
                                  Any other approval (incl. `spend-past-cap`) → 409, stays pending
POST /api/approvals/:id/answer   answer an agent's `operator.question` (or a `goal-decision`) — 404 | 409
                                  body: { answer: string } (1-4000 chars, trimmed); status → `approved`
                                  with `reason` = the answer, then the run resumes like approve.
                                  Any other action or an already-decided approval → 409, stays as is
```

## Operator token

Two tokens layer on the API. The **instance token** (`x-zibby-instance-token` header or the
`zibby_instance` cookie, `docs/api/instance-auth.md`) is the outer layer: every `/api` route
except `/api/health` and the agent-callback MCP routes needs it, reads included, so only the
operator's own browsers, the desktop app and the self-API client get in at all. The
**operator token** below is the inner, agent-proof layer on the decision routes. A paired
browser holds both; an agent's self-API client gets the instance token, never the operator
token.

Every decision route (`approve` / `reject` / `revise` / `answer`) requires the header
`x-zibby-operator-token` (`OPERATOR_TOKEN_HEADER` in `@zibby/contracts`); missing or wrong
→ `401 { message }`. So does every mutating inbox route (`POST /api/inbox/prs/review`,
`/rebase`, `/address-comments`, `PUT /api/inbox/state`) — rebase and address-comments
auto-approve their push "authorised by the click", so the click must be the operator's
(`OperatorTokenGuard` on `InboxController`, exported from `ApprovalsModule`). The same guard
covers every write to the extension registries, since each can make ZIBBY run code: hooks
(`/api/hooks`), MCP servers and their credentials (`/api/mcp-servers`) and plugin marketplaces
(`/api/marketplaces` connect / remove / update / install / uninstall), see
[extensibility.md](./extensibility.md) and [marketplaces.md](./marketplaces.md). Every write
on `/api/downloads` needs it as well ([downloads.md](./downloads.md)).
`GET` / `HEAD` / `OPTIONS` pass unguarded.

Two routes stay open but guard single fields with `requireOperatorTokenIf` (same header, same
`401 { message }`): `PUT /api/system/config` when `aiEngine` or `opencodeModel` changes, and
agent create/update when `engine` or `engineModel` changes. Saving anything else on those
routes needs no token. See [`ai-engines.md`](ai-engines.md). The same rule (only the operator
widens, anyone narrows) guards every gate-rule write, `POST /api/tasks` with `engine` /
`engineModel`, an enabled or widened goal ([`goals.md`](goals.md)), a mandate flag turned on
([`mandate.md`](mandate.md)) and a raised or removed budget threshold ([`budget.md`](budget.md)).

The expected token resolves from `ZIBBY_OPERATOR_TOKEN`, else the 0600 file
`ZIBBY_OPERATOR_TOKEN_FILE ?? ~/.config/zibby/operator-token` (an absolute path — dotenv does
not expand `~`). It is resolved at boot (the file is created then, and its path — never the
value — is logged once: _"Operator token at … — paste it into Settings → General"_). If none
resolves the routes stay `401` (fail closed) and resolution is retried on the next request.
The web app sends the token pasted in Settings → General (`localStorage["zibby.operatorToken"]`)
on every request.

**Guarantee:** an agent cannot decide approvals unless it obtains the token. Every `claude`
child and every git/gh child (`shared/git-exec.ts` — git runs hooks from agent worktrees)
gets its env from `agentBaseEnv()` (both variables stripped), and the PreToolUse hook denies
Bash commands hitting the decision URLs or `.config/zibby` (`//` and `/./` collapsed), and
Read/Grep/Glob/Write/Edit whose path — resolved against the call's cwd and through symlinks —
lands in that directory.

**Known ceiling.** Agents run as the same OS user as the operator, so this is not a hard
boundary. The same user can still reach the token through a Bash path the hook can't see
statically (`cd ~/.config && cat zibby/*`, a glob, a `node -e` one-liner), the browser's
profile storage (`localStorage`), `ps eww` of the API process when the token is provided via
env, or a `.env` file in the repo. Prefer the default file over `ZIBBY_OPERATOR_TOKEN` /
`.env`. The agent sandbox below closes the file paths; the browser profile, `ps eww` and
`.env` routes remain (upgrade path: running agents as a separate OS user).

**Closing the ceiling: the agent sandbox.** On macOS (unless `ZIBBY_AGENT_SANDBOX=0` is set in the API's environment), agent processes are started through `/usr/bin/sandbox-exec` with a profile that allows everything except reading or writing the token directories (`~/.config/zibby` and the directories of `ZIBBY_OPERATOR_TOKEN_FILE` / `ZIBBY_INSTANCE_TOKEN_FILE`) and the stored-secret dirs below, so the kernel refuses them to the agent and to every process it starts, whatever path or tool it uses (`shared/agent-sandbox.ts`). A remote chat turn's own config file in the chat dir is carved back out read-only (`docs/api/chat.md`). It covers runs (`RunnerCore`), remote chat turns and the one-shot `claude` helpers; the operator's own interactive chat session stays outside it. On by default (operator's decision, 2026-12-11). Exercised under it: a real `claude -p` turn with a Bash tool call, and headless Chromium and system Chrome launches.

**Stored secrets in the data dir.** The same hook also denies agent runs any Read/Grep/Glob/
Write/Edit path, Grep/Glob search root, glob pattern or Bash command that reaches the
integration, MCP, AI-provider, project and download-provider credential dirs, `<dataDir>/.secrets` (run/KB
bearers) and the chat dir (live chat MCP bearers). RunnerCore pins their resolved paths in
`ZIBBY_SECRET_DIRS` (`storedSecretDirs()` in `shared/agent-sandbox.ts`). Bash text is matched on the
absolute path and its `~/…`, `$HOME/…`, `${HOME}/…` forms (quotes and backslash escapes
dropped), plus every word resolved against the call's cwd and through symlinks. Plainly: this
is command-text matching, a ceiling, not a boundary. The boundary is the agent sandbox, which
denies the same list (one list, so it cannot drift): a path built at runtime (a variable, `cd`
then a relative name, a script, a recursive Bash search started above the data dir) gets
`Operation not permitted` from the kernel. With the sandbox off (`ZIBBY_AGENT_SANDBOX=0`, or
not macOS) this hook check is all there is. The opencode run gate spawns the same hook with the run's env, so both engines get the same list. Chat turns do not go through RunnerCore and get no `ZIBBY_SECRET_DIRS` hook list (the opencode chat gate refuses the whole data dir and the recipes root through `protectedDirs()`), but a remote chat turn runs under the same sandbox profile.

## Agent questions (`ask_operator`)

An agent that is blocked on a fact only the operator knows calls the
`mcp__zibby-run__ask_operator({ question })` tool (the `OPERATING_CONTRACT` tells it
to, once, with one concrete question — never for a permission or a confirmation).

1. The PreToolUse approval hook classifies the call as `operator.question` (context
   `{ riskType: "question", summary: <question>, consequence }`; an empty question
   is still gated as `(empty question)`).
2. `operator.question` is a locked `ask:human` floor entry, so no agent, department
   or catalog rule can weaken it. The run holds on a normal `agent` /
   `workflow-stage` approval whose `detail` is that context.
3. `POST /approvals/:id/answer` stores the answer as `reason` and resumes the run.
   Rejecting stops the run, as for any other approval.
4. The held tool call proceeds to `RunMcpController` (`POST /api/runs/mcp`, the
   `zibby-run` server seeded by `McpServersStorageService` with the run bearer token,
   behind `KbMcpAuthGuard`). It returns the newest approved answer to that question
   for the calling run (`X-Zibby-Run-Id`; a stage's approval run id is
   `<workflowRunId>.<stage>`, so the prefix matches too; an agent's header carries
   `<agentId>_<startedMs>` and its approval the core id `<agentId>_<startedMs>_<pid>`,
   so an `agent`-kind approval also matches when only a numeric pid follows). No run id, or the chat
   token → an `isError` result. No recorded answer (e.g. a plain approve) →
   "No answer was recorded. Decide yourself or stop." It never waits and never
   answers on its own.

`mcp__zibby-run__ask_advisor` (TODO 9, see `docs/api/workflows.md` — Phase advisor)
is the rung before this: it asks a model, not the operator, so the hook does not gate
it. It cannot settle scope or acceptance-criteria questions: those, a missing advisor,
the call cap and any failure all send the agent on to `ask_operator`, whose floor is
unchanged.

A client can never create an Approval directly — only the server (a runner or
triage flow) generates them. This prevents forging a decision (Law 4).

## MCP / connector calls (A28)

An agent run's (or workflow stage's) call to an MCP server outside ZibbyOS's own
(`zibby-entities`, `zibby-kb`, `zibby-run`) and outside the run's registry servers raises an
intent through the approval hook on
both engines (`docs/api/runner.md`, _The approval hook_). A read-only tool name raises
`mcp.read` (system rule `floor-mcp.read`, **notify**: runs, recorded as a `gate-decision`
activity entry); every other tool raises `mcp.write` (system rule `floor-mcp.write`,
**ask**, resolve human), unless its name looks like a Never-rule action (`pr.merge`,
`payment`, `purchase`, `delete`, `deploy`, `send_email`), which keeps that rule. An `ask`
becomes an ordinary `agent` / `workflow-stage` approval: `action` = `mcp.write` (or the
mapped action), `detail` = the enrichment JSON with `riskType` `odeslani` (`platba` for
payment / purchase, `mazani` for delete, `push` for a merge), `summary` `Zápis přes MCP:
<server> · <tool>`, a Czech `consequence`, and a `command` preview (`shell: "mcp"`,
`cmd: "<server> · <tool> <arguments JSON, ≤600 chars>"`). The intent also carries
`tool` (`mcp__<server>__<tool>`) and `scope` (the server id), so a gate rule can target
one tool or server.

Autonomy does **not** cover `mcp.write`: its "channel communication" class is the reply to
an inbound channel item that ZibbyOS drafted, not an arbitrary post an agent decides to make
mid-run — and a prompt-injected run must not get an outbound Slack post for free (Law 4).

**Registry servers are exempt** (A28 amendment). A server the operator registered and
enabled in the ZibbyOS MCP registry (`/api/mcp-servers`) and the run was granted keeps the
pre-A28 behaviour: its calls raise no intent (e.g. `playwright` in `web-qa` /
`pr-review-browser`). The classification above applies to servers mounted from the
operator's Claude Code inventory (A27) and to any MCP tool the run did not get from the
registry. Registering a server is the trust decision; to gate one again, remove it from the
registry and grant it from the inventory instead.

**No per-server exemption.** The floor takes the strictest matching rule and the only rule
source is the autonomy table, so a single server can't be allowed on top of an `ask` floor and
there are no operator rules to add a server-scoped `ask`. `floor-mcp.write` is one level per
place (`mcpWrite` in the autonomy levels); to trust a server, register it in the MCP registry.

## Surfaced in the UI

There is no standalone `/approvals` queue page; a pending approval surfaces
wherever the thing it gates is already visible:

- **Run detail** — the LIVE feed's NEEDS YOU banner (`RunApprovalBanner`) shows
  the action, its consequence and, at a PR gate, the would-publish diffstat, with
  hold-to-approve (`HoldButton`), REVISE (stage approvals) and REJECT. An agent's
  `operator.question` shows as a question banner and is answered from the composer.
  Rejecting records the denial and stops the run as interrupted, keeping its partial
  output, so it stays in the feed and answerable.
- **Overview** — an `ApprovalsPanel` lists pending approvals across the
  system, and the overview page shows a pending-count badge.
- **Agent detail** — `ApprovalCard` surfaces an approval tied to that agent.

## Activity records

| Event                | When                    |
| -------------------- | ----------------------- |
| `approval-requested` | An approval was created |
| `approval-approved`  | The operator approved   |
| `approval-rejected`  | The operator rejected   |

<!-- ZibbyOS ZB-08 (2026-09-25): deny gains an optional operator reason (O-12). -->
