# Test and demo environment switches

Never set any of these in production. They exist for the test harnesses and for a token-free
demo run. Variables only a test fixture reads (`FAKE_CLAUDE_*`, `CHAT_EVAL`, `ZIBBY_SOAK`) are
documented in that fixture.

The API names any old, renamed or removed variable it finds set in one boot warning, and
refuses to start on `AGENT_RUNNER_MODE=demo` (`apps/api/src/shared/removed-env.ts`).

## Test switches

| Variable                                                                                                                                                                       | Effect                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `TEST_AGENT_RUNNER_MODE`                                                                                                                                                       | `demo` = workflow stages run the token-free stand-in. Unset (or anything else) = the **real** `claude` |
| `TEST_AGENT_DEMO_STEPS` / `TEST_AGENT_DEMO_DELAY_MS`                                                                                                                           | Step count and delay of a demo stage                                                                   |
| `TEST_WORKFLOW_DEMO_FAIL_PHASES` / `TEST_WORKFLOW_DEMO_LIMIT_PHASES` / `TEST_WORKFLOW_DEMO_GAP_PHASES` / `TEST_WORKFLOW_DEMO_DRIFT_PHASES` / `TEST_WORKFLOW_DEMO_EMIT_LEARNED` | Comma-separated phase ids the demo stage fails, limit-pauses, gaps, drifts or writes learned notes for |
| `TEST_WORKFLOW_DEMO_FIXTURE_DIR`                                                                                                                                               | Work products a demo stage copies                                                                      |
| `TEST_WORKFLOW_DEMO_STAGE_SCRIPT`                                                                                                                                              | Replaces the demo stage script                                                                         |
| `TEST_OPENAI_STAGE_BACKOFF_MS`                                                                                                                                                 | Retry backoff of the OpenAI tool stage                                                                 |
| `TEST_CHANNEL_ADAPTER_MODE`                                                                                                                                                    | `fake` = fake operator channel                                                                         |
| `TEST_CHANNEL_FAKE_DIR`                                                                                                                                                        | Set = fake channel adapter for every kind, reading fixtures there                                      |
| `TEST_CHANNEL_FAKE_FAIL`                                                                                                                                                       | The fake adapter fails                                                                                 |
| `TEST_CHANNEL_POLL_RETRIES` / `TEST_CHANNEL_POLL_BACKOFF_MS` / `TEST_MONITOR_POLL_RETRIES` / `TEST_MONITOR_POLL_BACKOFF_MS`                                                    | Poll retry count and backoff                                                                           |
| `TEST_COMMS_GRADUATION_THRESHOLD`                                                                                                                                              | Approvals in a row before a reply kind graduates                                                       |
| `TEST_BROWSER_PROFILES_DIR`                                                                                                                                                    | Browser profiles of connected services                                                                 |
| `TEST_MARKETPLACES_CLONE_DIR` / `TEST_CLAUDE_PLUGINS_DIR`                                                                                                                      | Marketplace clones and Claude Code's plugins dir                                                       |
| `TEST_VAULT_DIR`                                                                                                                                                               | Vault override; the real vault is set in Settings → Runtime → Mozek                                    |
| `TEST_BACKUP_DATE`                                                                                                                                                             | Backup date of `backup.sh` (`YYYY-MM-DD`)                                                              |
