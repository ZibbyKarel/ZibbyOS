import type { InboxRoadmapItem } from "@zibby/contracts";
import { MenuButtonTestId } from "@zibby/design-system";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, renderWithProviders, screen } from "../../../test/render";
import { IssueRow, IssueRowTestId } from "./IssueRow";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const item = (over: Partial<InboxRoadmapItem> = {}): InboxRoadmapItem => ({
  id: "i1",
  projectId: "api",
  level: "task",
  name: "Retry webhook deliveries",
  description: "",
  source: { kind: "jira", integrationId: "jira-1", externalId: "1", externalKey: "API-1" },
  attachments: [],
  dependsOn: [],
  dependsOnFromSource: [],
  lifecycle: "todo",
  runs: [],
  syncNotes: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  project: { id: "api", name: "API platform" },
  hidden: false,
  ...over,
});

const run = { taskId: "t1", startedAt: "2026-01-01T00:00:00.000Z", outcome: "failed" as const };

function renderRow(it: InboxRoadmapItem, onProcess = vi.fn()) {
  renderWithProviders(
    <IssueRow
      item={it}
      now={Date.now()}
      onProcess={onProcess}
      onToggleHidden={vi.fn()}
      processing={false}
    />,
  );
  return onProcess;
}

const openMenu = () => fireEvent.click(screen.getByTestId(MenuButtonTestId.Trigger));
const processEntry = () => screen.queryByTestId(`${MenuButtonTestId.Item}-process`);

describe("IssueRow process action (todo-14)", () => {
  it("keeps the primary button for a new issue, not a menu entry", () => {
    renderRow(item());
    expect(screen.getByTestId(IssueRowTestId.Process)).toBeInTheDocument();
    openMenu();
    expect(processEntry()).toBeNull();
  });

  it("moves process into the menu for a running issue without run or PR", () => {
    const onProcess = renderRow(item({ lifecycle: "running" }));
    expect(screen.queryByTestId(IssueRowTestId.Process)).toBeNull();
    openMenu();
    fireEvent.click(processEntry()!);
    expect(onProcess).toHaveBeenCalled();
  });

  it("offers neither with a run or a linked PR", () => {
    renderRow(item({ runs: [run] }));
    expect(screen.queryByTestId(IssueRowTestId.Process)).toBeNull();
    openMenu();
    expect(processEntry()).toBeNull();
  });

  it("offers neither with a linked PR on a running issue", () => {
    renderRow(
      item({ lifecycle: "running", linkedPr: { number: 9, url: "https://x/pull/9", title: "x" } }),
    );
    openMenu();
    expect(processEntry()).toBeNull();
  });
});
