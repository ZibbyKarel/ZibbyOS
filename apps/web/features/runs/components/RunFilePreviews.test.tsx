import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../../i18n/messages/en.json";
import { RunFilePreviews, RunFilePreviewsTestId } from "./RunFilePreviews";

type Entry = { path: string; kind: "file" | "dir"; size: number; modifiedAt: string };
/** Listing per run id; one fake `useQueries` answers each query by its run id. */
let listings: Record<string, Entry[]> = {};
vi.mock("../../../state/api", () => ({
  API_URL: "http://api",
  apiClient: {
    taskRuns: {
      listTaskRunFiles: {
        useQueries: ({
          queries,
          combine,
        }: {
          queries: { queryData: { params: { runId: string } } }[];
          combine: (r: { data?: unknown }[]) => unknown;
        }) =>
          combine(
            queries.map((q) => ({
              data: { entries: listings[q.queryData.params.runId] ?? [] },
            })),
          ),
      },
    },
  },
}));
// three needs WebGL: the viewer is replaced by a marker.
vi.mock("./ModelViewer", () => ({
  ModelViewer: ({ url, format }: { url: string; format: string }) => (
    <div data-format={format} data-testid="model-viewer-stub" data-url={url} />
  ),
}));

const file = (path: string, size = 1) => ({ path, kind: "file" as const, size, modifiedAt: "" });
const run = { runId: "r_1", stageRuns: [{ childRunId: "c_1" }, { childRunId: "c_1" }, {}] };
const renderIt = () =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <RunFilePreviews enabled run={run} />
    </NextIntlClientProvider>,
  );

describe("RunFilePreviews", () => {
  it("renders the right preview per file kind, served from the run file route", () => {
    listings = {
      r_1: [
        file("previews/hero.png"),
        file("book/interior.pdf"),
        file("model/part.stl"),
        file("model/part.3mf"),
        file("run.json"),
      ],
    };
    renderIt();
    expect(screen.getByTestId(RunFilePreviewsTestId.Image)).toHaveAttribute(
      "src",
      expect.stringContaining("/api/tasks/runs/r_1/file?path=previews%2Fhero.png"),
    );
    expect(screen.getByTestId(RunFilePreviewsTestId.Pdf)).toHaveAttribute(
      "src",
      expect.stringContaining("path=book%2Finterior.pdf"),
    );
    const models = screen.getAllByTestId("model-viewer-stub");
    expect(models.map((m) => m.getAttribute("data-format"))).toEqual(["stl", "3mf"]);
  });

  it("renders nothing when no file is previewable", () => {
    listings = { r_1: [file("run.json"), file("notes.md")] };
    renderIt();
    expect(screen.queryByTestId(RunFilePreviewsTestId.Root)).toBeNull();
  });

  it("also previews child runs' files, each via its own run route, deduping repeats", () => {
    listings = {
      r_1: [file("output/hero.png", 5)],
      c_1: [file("previews/hero.png", 5), file("model/part.stl", 9)],
    };
    renderIt();
    expect(screen.getAllByTestId(RunFilePreviewsTestId.Image)).toHaveLength(1);
    const [stub] = screen.getAllByTestId("model-viewer-stub");
    expect(stub).toHaveAttribute("data-url", expect.stringContaining("/runs/c_1/file?path=model"));
  });
});
