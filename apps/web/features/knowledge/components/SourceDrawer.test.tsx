import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import cs from "../../../i18n/messages/cs.json";
import type { BrainSourceInfo } from "../hooks/useBrainData";
import { SourceDrawer, SourceDrawerTestId } from "./SourceDrawer";

let vaultPath: string | undefined;
vi.mock("../../machine", () => ({ useMachineConfigQuery: () => ({ data: { vaultPath } }) }));

const sources = [
  { id: "vault", name: "ZibbyOS", kind: "vault", state: "ready", notes: 3, retry: vi.fn() },
] as unknown as BrainSourceInfo[];

function renderDrawer() {
  return render(
    <NextIntlClientProvider locale="cs" messages={cs}>
      <SourceDrawer
        open
        onClose={vi.fn()}
        onRetrySync={vi.fn()}
        onUpdateAll={vi.fn()}
        running={false}
        sourceColor={() => "#fff"}
        sources={sources}
        sync={{}}
      />
    </NextIntlClientProvider>,
  );
}

describe("SourceDrawer vault row", () => {
  it("labels the vault as the main brain and shows the configured path", () => {
    vaultPath = "~/Vault";
    renderDrawer();
    const row = screen.getByTestId(`${SourceDrawerTestId.Row}-vault`);
    expect(row).toHaveTextContent("Hlavní mozek");
    expect(row).not.toHaveTextContent("ZibbyOS");
    expect(screen.getByTestId(SourceDrawerTestId.VaultPath)).toHaveTextContent("~/Vault");
  });

  it("omits the path when none is configured", () => {
    vaultPath = undefined;
    renderDrawer();
    expect(screen.getByTestId(`${SourceDrawerTestId.Row}-vault`)).toHaveTextContent("Hlavní mozek");
    expect(screen.queryByTestId(SourceDrawerTestId.VaultPath)).not.toBeInTheDocument();
  });
});
