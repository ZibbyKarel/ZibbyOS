import { Injectable, Optional } from "@nestjs/common";
import type { CredentialsInput, Integration, TestResult } from "@zibby/contracts";
import type { ConnectionTester } from "../../integrations/connection-tester";
import { GitlabClient } from "../../git-host/gitlab-client";
import { OperatorChannelStore } from "../../operator-channel/operator-channel.store";
import type { ChannelAdapter } from "./adapter";
import { CalendarChannelAdapter } from "./calendar.adapter";
import { EmailChannelAdapter } from "./email.adapter";
import { FakeChannelAdapter } from "./fake.adapter";
import { GitHubChannelAdapter } from "./github.adapter";
import { GitlabChannelAdapter } from "./gitlab.adapter";
import { JiraChannelAdapter } from "./jira.adapter";
import { SentryChannelAdapter } from "./sentry.adapter";
import { SlackChannelAdapter } from "./slack.adapter";

/**
 * Resolves the {@link ChannelAdapter} for an integration. In production it always picks
 * the real adapter by `integration.kind`. The kind-agnostic {@link FakeChannelAdapter}
 * is a test-only seam: it is substituted for every kind ONLY when `TEST_CHANNEL_FAKE_DIR` is
 * set (the offline e2e/unit mode), an env the harness owns — never operator-facing config.
 * This is ALSO the integrations module's {@link ConnectionTester} — the 5.1 stub is gone;
 * `test()` now performs the real (or faked) probe through the resolved adapter.
 */
@Injectable()
export class AdapterRegistry implements ConnectionTester {
  private readonly slack: SlackChannelAdapter;
  private readonly email = new EmailChannelAdapter();
  private readonly jira = new JiraChannelAdapter();
  private readonly github = new GitHubChannelAdapter();
  private readonly gitlab = new GitlabChannelAdapter(new GitlabClient());
  private readonly calendar = new CalendarChannelAdapter();
  private readonly sentry = new SentryChannelAdapter();
  private readonly fake = new FakeChannelAdapter();

  /** The operator-channel store is optional so unit tests can `new AdapterRegistry()`. */
  constructor(@Optional() operatorChannel?: OperatorChannelStore) {
    // The Slack adapter skips the operator-channel bot DM (read live from its settings).
    this.slack = new SlackChannelAdapter(fetch, async () =>
      operatorChannel ? (await operatorChannel.readSettings()).dmChannelId : undefined,
    );
  }

  /** Test-only fake-channel seam — on iff the harness set `TEST_CHANNEL_FAKE_DIR`. */
  private fakeMode(): boolean {
    return Boolean(process.env.TEST_CHANNEL_FAKE_DIR);
  }

  /** The adapter that should service this integration this run. */
  resolve(kind: Integration["kind"]): ChannelAdapter {
    if (this.fakeMode()) return this.fake;
    switch (kind) {
      case "slack":
        return this.slack;
      case "email":
        return this.email;
      case "jira":
        return this.jira;
      case "github":
        return this.github;
      case "gitlab":
        return this.gitlab;
      case "calendar":
        return this.calendar;
      case "sentry":
        return this.sentry;
    }
  }

  /**
   * The Slack adapter for a proactive send (the goal engine's `message`). Refused in the
   * fake-channel mode: an offline harness must never reach real Slack.
   */
  slackOutbound(): Pick<SlackChannelAdapter, "userInfo" | "postMessage"> {
    if (this.fakeMode()) throw new Error("fake channel mode: no outbound Slack");
    return this.slack;
  }

  /** ConnectionTester: probe the integration through its resolved adapter. */
  test(integration: Integration, creds: CredentialsInput): Promise<TestResult> {
    return this.resolve(integration.kind).test(integration, creds);
  }
}
