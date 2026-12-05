import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type RunTailState,
  observeCompletion,
  outputPath,
  readTailState,
  removeDurableFiles,
  tailStatePath,
  verdictFor,
  writeTailState,
} from "./run-durable";

const SES = "ses_e2f4ac182ffeEwUpucbRhPU1Rq";
const OC_TOOL_CALLS = `{"type":"step_finish","timestamp":1794502904443,"sessionID":"${SES}","part":{"id":"prt_2","type":"step-finish","reason":"tool-calls","cost":0.0125}}`;
const OC_STOP = `{"type":"step_finish","timestamp":1794502904999,"sessionID":"${SES}","part":{"id":"prt_9","type":"step-finish","reason":"stop","cost":0.01}}`;
const OC_ERROR = `{"type":"error","sessionID":"${SES}","error":{"type":"provider.no-route","message":"x"}}`;

describe("observeCompletion", () => {
  it("claude: a successful result is success", () => {
    expect(
      observeCompletion('{"type":"result","subtype":"success","is_error":false}', false, "unknown"),
    ).toBe("success");
    expect(observeCompletion('{"type":"result","subtype":"success"}', false, "unknown")).toBe(
      "success",
    );
  });
  it("claude: an error result is failed", () => {
    expect(
      observeCompletion('{"type":"result","subtype":"success","is_error":true}', false, "unknown"),
    ).toBe("failed");
    expect(
      observeCompletion('{"type":"result","subtype":"error_max_turns"}', false, "unknown"),
    ).toBe("failed");
  });
  it("claude: other lines return prev", () => {
    expect(observeCompletion('{"type":"assistant"}', false, "success")).toBe("success");
    expect(observeCompletion("PROGRESS 5", false, "unknown")).toBe("unknown");
    expect(observeCompletion('{"type":"result"', false, "failed")).toBe("failed");
  });
  it("opencode: step_finish stop is success, tool-calls leaves it unknown", () => {
    expect(observeCompletion(OC_STOP, true, "unknown")).toBe("success");
    expect(observeCompletion(OC_TOOL_CALLS, true, "unknown")).toBe("unknown");
    expect(observeCompletion(OC_TOOL_CALLS, true, "success")).toBe("success");
  });
  it("opencode: an error event is failed; other lines return prev", () => {
    expect(observeCompletion(OC_ERROR, true, "unknown")).toBe("failed");
    expect(observeCompletion('{"type":"text","part":{"text":"hi"}}', true, "unknown")).toBe(
      "unknown",
    );
  });
});

describe("verdictFor", () => {
  const v = (
    completion: RunTailState["completion"],
    over: Partial<Pick<RunTailState, "pct" | "blockedReason" | "limitSeen">> = {},
  ) => verdictFor({ completion, pct: 0, blockedReason: null, limitSeen: false, ...over });
  it("table", () => {
    expect(v("success")).toBe("done");
    expect(v("success", { blockedReason: "no perm" })).toBe("error");
    expect(v("success", { limitSeen: true })).toBe("done");
    expect(v("failed")).toBe("interrupted");
    expect(v("unknown", { limitSeen: true, pct: 100 })).toBe("interrupted");
    expect(v("unknown", { pct: 100 })).toBe("done");
    expect(v("unknown", { pct: 99 })).toBe("interrupted");
  });
});

describe("tail state files", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "run-durable-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  const state = (): RunTailState => ({
    outputFile: outputPath(dir, "r1"),
    offset: 42,
    logSize: 7,
    gateOffset: 0,
    pidFingerprint: "Fri Dec  5 10:00:00 2026",
    pct: 30,
    costUsd: 0.5,
    sessionId: "s1",
    limitSeen: false,
    limitResetsAt: null,
    blockedReason: null,
    completion: "unknown",
    savedAt: new Date().toISOString(),
  });

  it("paths", () => {
    expect(outputPath(dir, "r1")).toBe(path.join(dir, "r1.out"));
    expect(tailStatePath(dir, "r1")).toBe(path.join(dir, "r1.tail.json"));
  });

  it("round-trips with mode 0600", async () => {
    await writeTailState(dir, "r1", state());
    const read = await readTailState(dir, "r1");
    expect(read?.offset).toBe(42);
    expect(read?.sessionId).toBe("s1");
    expect((await fs.stat(tailStatePath(dir, "r1"))).mode & 0o777).toBe(0o600);
  });

  it("a torn or missing file reads as null", async () => {
    expect(await readTailState(dir, "nope")).toBeNull();
    await fs.writeFile(tailStatePath(dir, "r1"), '{"outputFile":"/x","off');
    expect(await readTailState(dir, "r1")).toBeNull();
  });

  it("removeDurableFiles removes .out and .tail.json", async () => {
    await writeTailState(dir, "r1", state());
    await fs.writeFile(outputPath(dir, "r1"), "x");
    await removeDurableFiles(dir, "r1");
    expect(await fs.readdir(dir)).toEqual([]);
  });
});
