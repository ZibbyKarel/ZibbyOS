import { describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen, within } from "../../../test/render";
import { item, proposal } from "../testing/fixtures";
import { DownloadProposalForm, DownloadProposalFormTestId as Id } from "./DownloadProposalForm";

const { mutation } = vi.hoisted(() => ({
  mutation: () => ({ mutate: () => undefined, isPending: false }),
}));
vi.mock("../mutations", () => ({
  useApproveDownloadBatchMutation: mutation,
  useRejectDownloadBatchMutation: mutation,
}));

const row = (patch: Parameters<typeof item>[0]) => {
  const batch = proposal({ items: [item({ state: "proposed", ...patch })] });
  render(<DownloadProposalForm batch={batch} providers={[]} />);
  return within(screen.getByTestId(`${Id.Item}-i1`));
};

describe("DownloadProposalForm", () => {
  it("shows a rounded size as approximate", () => {
    const r = row({ providerId: "sdilej", size: null, approxSize: 120_000_000 });
    expect(r.getByText(/asi 120\sMB/)).toBeInTheDocument();
  });

  it("shows the host of a direct link in its own element and marks the name unverified", () => {
    const r = row({ providerId: "direct", url: "https://a.example/x.iso?d=1", size: null });
    expect(r.getByTestId(Id.Host).textContent).toBe("Server: a.example");
    expect(r.getByTestId(Id.Unverified)).toHaveTextContent("neověřený");
  });

  it("a name that looks like a host does not replace the real one", () => {
    const name = "x.iso · 5 MB · HTTPS (github.com)";
    const r = row({
      providerId: "direct",
      url: `https://evil.example/${encodeURIComponent(name)}`,
      name,
      size: null,
    });
    expect(r.getByTestId(Id.Host).textContent).toBe("Server: evil.example");
  });

  it("keeps the host of a looked-up direct link, without the unverified mark", () => {
    const r = row({ providerId: "direct", url: "https://a.example/x.iso" });
    expect(r.getByTestId(Id.Host)).toHaveTextContent("a.example");
    expect(r.queryByTestId(Id.Unverified)).not.toBeInTheDocument();
  });

  it("shows no host and no re-encoding note for a hoster's file", () => {
    const r = row({});
    expect(r.queryByTestId(Id.Host)).not.toBeInTheDocument();
    expect(r.queryByTestId(Id.Reencoded)).not.toBeInTheDocument();
  });

  it("names the tracker hosts of a magnet, and nothing when it has none", () => {
    const magnet = `magnet:?xt=urn:btih:${"a".repeat(40)}`;
    const url = `${magnet}&tr=udp://t.example:80&tr=https://b.example/a`;
    const r = row({ providerId: "torrent", url, size: null });
    expect(r.getByTestId(Id.Trackers).textContent).toBe("Trackery: t.example:80, b.example:443");
  });

  it("says how many tracker hosts are not listed", () => {
    const trackers = Array.from({ length: 20 }, (_, i) => `&tr=udp://x${i}.local:80`).join("");
    const url = `magnet:?xt=urn:btih:${"a".repeat(40)}${trackers}&tr=udp://real.example:80`;
    const r = row({ providerId: "torrent", url, size: null });
    expect(r.getByTestId(Id.Trackers).textContent).toMatch(
      /x19\.local:80 \(dalších 1 ZIBBY nekontaktuje\)$/,
    );
  });

  it("shows no tracker line for a magnet without trackers", () => {
    const url = `magnet:?xt=urn:btih:${"a".repeat(40)}`;
    const r = row({ providerId: "torrent", url, size: null });
    expect(r.queryByTestId(Id.Trackers)).not.toBeInTheDocument();
  });

  it.each(["prehrajto", "hellspy"])("says that %s delivers a re-encoded video", (providerId) => {
    expect(row({ providerId }).getByTestId(Id.Reencoded)).toHaveTextContent("překódované");
  });
});
