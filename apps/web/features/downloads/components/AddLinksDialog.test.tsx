import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import { AddLinksDialog, AddLinksDialogTestId as Id } from "./AddLinksDialog";

const add = vi.hoisted(() => vi.fn());

vi.mock("../mutations", () => ({
  useAddCollectorLinksMutation: () => ({ mutate: add, reset: vi.fn(), isPending: false }),
}));

const MAGNET = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Big+Film";

const paste = async (text: string) => {
  render(<AddLinksDialog open onAdded={vi.fn()} onClose={vi.fn()} />);
  await userEvent.click(screen.getByTestId(Id.Links));
  await userEvent.paste(text);
};

beforeEach(() => add.mockReset());

describe("AddLinksDialog", () => {
  it("sends a magnet and a web link together", async () => {
    await paste(`${MAGNET}\nhttps://webshare.cz/file/a`);
    await userEvent.click(screen.getByTestId(Id.Submit));
    expect(add.mock.calls[0]?.[0]).toEqual({
      body: { urls: [MAGNET, "https://webshare.cz/file/a"] },
    });
  });

  it("refuses a magnet without a v1 hash, even beside a valid link", async () => {
    await paste("magnet:?dn=x\nhttps://webshare.cz/file/a");
    expect(screen.getByTestId(Id.Problem)).toHaveTextContent("btih");
    expect(screen.getByTestId(Id.Submit)).toBeDisabled();
  });

  it("refuses a plain http link", async () => {
    await paste("http://webshare.cz/file/a");
    expect(screen.getByTestId(Id.Problem)).toBeInTheDocument();
    expect(screen.getByTestId(Id.Submit)).toBeDisabled();
  });

  it("refuses another scheme", async () => {
    await paste("ftp://x");
    expect(screen.getByTestId(Id.Problem)).toHaveTextContent("https://");
    expect(screen.getByTestId(Id.Submit)).toBeDisabled();
  });
});
