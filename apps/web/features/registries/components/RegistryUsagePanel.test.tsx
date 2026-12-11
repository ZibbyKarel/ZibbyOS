import { describe, expect, it } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import { RegistryDetailSideTestId, RegistryUsagePanel } from "./RegistryDetailSide";

const SINCE = "2026-12-01T00:00:00.000Z";

describe("RegistryUsagePanel (B11)", () => {
  it("a used command reads Used N× · last <relative> · counted since <date>", () => {
    render(
      <RegistryUsagePanel
        kind="commands"
        usage={{ count: 4, lastUsedAt: "2026-12-10T10:00:00.000Z", since: SINCE }}
      />,
    );
    const line = screen.getByTestId(RegistryDetailSideTestId.Usage);
    expect(line).toHaveTextContent(/^Použito 4× · naposledy .+ · počítáno od .*2026/);
    expect(screen.getByText("Použití")).toBeInTheDocument();
  });

  it("an unused command reads Not used since <date>, never a bare 0", () => {
    render(<RegistryUsagePanel kind="commands" usage={{ count: 0, since: SINCE }} />);
    const line = screen.getByTestId(RegistryDetailSideTestId.Usage);
    expect(line).toHaveTextContent(/^Nepoužito od .*2026$/);
    expect(line).not.toHaveTextContent("0×");
  });

  it("hooks use the honest runs wording in both states", () => {
    const { unmount } = render(
      <RegistryUsagePanel
        kind="hooks"
        usage={{ count: 2, lastUsedAt: "2026-12-10T10:00:00.000Z", since: SINCE }}
      />,
    );
    expect(screen.getByText("Běhy s tímto hookem")).toBeInTheDocument();
    expect(screen.getByTestId(RegistryDetailSideTestId.Usage)).toHaveTextContent(
      /^2 běhy · naposledy .+ · počítáno od /,
    );
    unmount();
    render(<RegistryUsagePanel kind="hooks" usage={{ count: 0, since: SINCE }} />);
    expect(screen.getByTestId(RegistryDetailSideTestId.Usage)).toHaveTextContent(
      /^Žádný běh od .*2026$/,
    );
  });

  it("renders nothing without usage data", () => {
    render(<RegistryUsagePanel kind="hooks" />);
    expect(screen.queryByTestId(RegistryDetailSideTestId.Usage)).toBeNull();
  });
});
