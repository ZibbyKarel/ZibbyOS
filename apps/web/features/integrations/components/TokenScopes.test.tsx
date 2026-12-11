import { renderWithProviders as render, screen } from "../../../test/render";
import { describe, expect, it } from "vitest";
import { TokenScopes, TokenScopesTestId } from "./TokenScopes";

describe("TokenScopes", () => {
  it("renders nothing while scopes are unknown", () => {
    render(<TokenScopes scopes={undefined} />);
    expect(screen.queryByTestId(TokenScopesTestId.Root)).not.toBeInTheDocument();
  });

  it("lists each scope as a tag", () => {
    render(<TokenScopes scopes={["repo", "read:org"]} />);
    expect(screen.getByText("Oprávnění")).toBeInTheDocument();
    expect(screen.getByText("repo")).toBeInTheDocument();
    expect(screen.getByText("read:org")).toBeInTheDocument();
  });

  it("says so when the token has no scopes", () => {
    render(<TokenScopes scopes={[]} />);
    expect(screen.getByText("Žádné scopes")).toBeInTheDocument();
  });
});
