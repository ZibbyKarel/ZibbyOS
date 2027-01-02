import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { IntendedAction } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { initInstanceRole, resetInstanceRoleForTest } from "../shared/instance-role";
import { formatClaudeStreamLine } from "./claude-stream-format";
import {
  INTENT_DIR_ENV,
  MAX_LOG_READ_BYTES,
  RunNotFoundError,
  RunnerCore,
  SECRET_DIRS_ENV,
  agentBaseEnv,
  agentSpawnEnv,
} from "./runner-core";
import type { BaseRun, KindStrategy } from "./runner-core.types";

// A minimal record + strategy mirroring how a real wrapper plugs into the core.
// `kind` defaults so a sidecar written before the field existed still parses.
const TestRecordSchema = z.object({
  runId: z.string(),
  kind: z.literal("agent").default("agent"),
  status: z.enum(["running", "done", "error", "interrupted", "awaiting-approval", "paused-limit"]),
  pct: z.number(),
  cwd: z.string(),
  startedAt: z.string(),
  pid: z.number(),
  logFile: z.string(),
  pgid: z.number().int().optional(),
  resumeAt: z.number().int().nullable().optional(),
  limitResumeCycles: z.number().int().nonnegative().optional(),
  label: z.string().default(""),
  engine: z.enum(["claude", "opencode"]).optional(),
});
type TestRecord = z.infer<typeof TestRecordSchema> & BaseRun;

const strategy: KindStrategy<TestRecord> = {
  schema: TestRecordSchema,
  assemble(base, spec) {
    return { ...base, kind: "agent", label: String(spec.extra.label ?? "") };
  },
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const NODE = process.execPath;

/** `process.kill(pid, 0)` probes liveness without signalling. */
function isProcAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A tiny inline child that prints a PROGRESS line then exits 0. */
function progressScript(pct: number): string[] {
  return ["-e", `console.log("PROGRESS ${pct}"); process.exit(0)`];
}

/**
 * A child that announces a mid-run INTENT (Variant B) then blocks polling its
 * sandbox for `intent-decision.json`: on `allow` it finishes 0, otherwise exits 1.
 */
function intentScript(cwd: string): string[] {
  const body = `const fs=require("node:fs");const p=require("node:path");const f=p.join(${JSON.stringify(
    cwd,
  )},"intent-decision.json");console.log("PROGRESS 10");process.stdout.write('INTENT {"action":"payment","metrics":{"purchase.amount":1200}}\\n');const t=setInterval(()=>{let r;try{r=fs.readFileSync(f,"utf8")}catch{return}clearInterval(t);let d;try{d=JSON.parse(r).decision}catch{d="deny"}if(d!=="allow")process.exit(1);console.log("PROGRESS 100");process.exit(0)},50)`;
  return ["-e", body];
}

/**
 * A child that announces its intent the *real-claude* way: it writes
 * `intent-request.json` into its cwd (as the PreToolUse hook would) instead of
 * printing an INTENT line, then blocks polling `intent-decision.json`.
 */
function fileIntentScript(cwd: string): string[] {
  const req = JSON.stringify(path.join(cwd, "intent-request.json"));
  const dec = JSON.stringify(path.join(cwd, "intent-decision.json"));
  const lock = JSON.stringify(path.join(cwd, "intent.lock"));
  // The real hook holds `intent.lock` (its pid) while a request is in flight, and only
  // accepts a decision that echoes its request's nonce (also after an API restart).
  const body = `const fs=require("node:fs");console.log("PROGRESS 10");fs.writeFileSync(${lock},String(process.pid));fs.writeFileSync(${req},JSON.stringify({action:"payment",metrics:{"purchase.amount":1200},nonce:"n-1"}));const t=setInterval(()=>{let r;try{r=fs.readFileSync(${dec},"utf8")}catch{return}let j;try{j=JSON.parse(r)}catch{j={}}if(j.nonce!=="n-1")return;clearInterval(t);if(j.decision!=="allow")process.exit(1);console.log("PROGRESS 100");process.exit(0)},50)`;
  return ["-e", body];
}

/** Poll the in-memory run until it reaches `status`, or throw on timeout. */
async function waitForStatus(
  core: RunnerCore<TestRecord>,
  runId: string,
  status: string,
  timeoutMs = 5000,
): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (core.get(runId).status === status) return;
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `waitForStatus: ${runId} never reached ${status} (now ${core.get(runId).status})`,
      );
    }
    await sleep(20);
  }
}

describe("RunnerCore", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "runner-core-"));
  });
  afterEach(async () => {
    // Tests spawn real detached children into `dir`; one may still be finalizing its
    // exit (flushing the log, releasing the sandbox) when cleanup runs, which races
    // the recursive remove to `ENOTEMPTY`. `maxRetries`/`retryDelay` is Node's
    // built-in remedy for exactly that transient on `fs.rm`.
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("spawns a child, captures the log, and reaches done with pct 100", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const run = await core.start({
      kind: "agent",
      ownerId: "agent-007",
      command: NODE,
      args: progressScript(55),
      cwd: path.join(dir, "agent-007_sandbox"),
      extra: { label: "hello" },
    });
    expect(run.runId.startsWith("agent-007_")).toBe(true);
    expect(run.label).toBe("hello");

    // Poll the log until the run reports done.
    let offset = 0;
    let log = "";
    for (let i = 0; i < 100; i++) {
      const chunk = await core.readLog(run.runId, offset);
      log += chunk.content;
      offset = chunk.nextOffset;
      if (chunk.done) break;
      await sleep(20);
    }
    expect(log).toContain("PROGRESS 55");
    expect(core.get(run.runId).status).toBe("done");
    expect(core.get(run.runId).pct).toBe(100);
  });

  it("does not report done for a run that ended while its log was being read", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const run = await core.start({
      kind: "agent",
      ownerId: "agent-tail",
      command: NODE,
      args: ["-e", "console.log('head'); setTimeout(() => console.log('tail'), 400)"],
      cwd: path.join(dir, "agent-tail_sandbox"),
      extra: { label: "tail" },
    });
    const open = fs.open.bind(fs);
    const spy = vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
      const fd = await open(...args);
      const close = fd.close.bind(fd);
      // The run writes its last line and ends between our read and the answer.
      fd.close = async () => {
        await waitForStatus(core, run.runId, "done");
        await close();
      };
      return fd;
    });
    const first = await core.readLog(run.runId, 0);
    spy.mockRestore();
    expect(first.content).not.toContain("tail");
    expect(first.done).toBe(false);
    const rest = await core.readLog(run.runId, first.nextOffset);
    expect(rest.content).toContain("tail");
    expect(rest.done).toBe(true);
  });

  it("spreads spec.env into the child process (per-project env/secrets seam)", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const run = await core.start({
      kind: "agent",
      ownerId: "agent-env",
      command: NODE,
      args: ["-e", "console.log('ENV ' + process.env.ZIBBY_TEST_SECRET); process.exit(0)"],
      cwd: path.join(dir, "agent-env_sandbox"),
      env: { ZIBBY_TEST_SECRET: "from-project" },
      extra: { label: "env" },
    });
    let offset = 0;
    let log = "";
    for (let i = 0; i < 100; i++) {
      const chunk = await core.readLog(run.runId, offset);
      log += chunk.content;
      offset = chunk.nextOffset;
      if (chunk.done) break;
      await sleep(20);
    }
    expect(log).toContain("ENV from-project");
  });

  it("never lets spec.env override the ZIBBY-owned intent-dir pin", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const sandbox = path.join(dir, "agent-pin_sandbox");
    const run = await core.start({
      kind: "agent",
      ownerId: "agent-pin",
      command: NODE,
      args: ["-e", `console.log('PIN ' + process.env.${INTENT_DIR_ENV}); process.exit(0)`],
      cwd: sandbox,
      // A hostile/clumsy project env must NOT be able to repoint the gate dir.
      env: { [INTENT_DIR_ENV]: "/tmp/evil" },
      extra: { label: "pin" },
    });
    let offset = 0;
    let log = "";
    for (let i = 0; i < 100; i++) {
      const chunk = await core.readLog(run.runId, offset);
      log += chunk.content;
      offset = chunk.nextOffset;
      if (chunk.done) break;
      await sleep(20);
    }
    expect(log).toContain(`PIN ${sandbox}`);
    expect(log).not.toContain("/tmp/evil");
  });

  it("shutdown() leaves a live child running and keeps its record + tail state", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const run = await core.start({
      kind: "agent",
      ownerId: "agent-longrun",
      command: NODE,
      args: ["-e", "console.log('PROGRESS 1'); setInterval(() => {}, 1000)"],
      cwd: path.join(dir, "agent-longrun_sandbox"),
      extra: { label: "long" },
    });
    await waitForStatus(core, run.runId, "running");
    const { pid } = core.get(run.runId);
    expect(isProcAlive(pid)).toBe(true);
    for (let i = 0; i < 200; i++) {
      if ((await fs.readFile(run.logFile, "utf8").catch(() => "")).length > 0) break;
      await sleep(25);
    }

    await core.shutdown();
    try {
      expect(isProcAlive(pid)).toBe(true);
      expect(core.get(run.runId).status).toBe("running");
      const sidecar = JSON.parse(await fs.readFile(path.join(dir, `${run.runId}.json`), "utf8"));
      expect(sidecar.status).toBe("running");
      const tail = JSON.parse(await fs.readFile(path.join(dir, `${run.runId}.tail.json`), "utf8"));
      expect(tail.offset).toBe(Buffer.byteLength("PROGRESS 1\n"));
      expect(await fs.readFile(run.logFile, "utf8")).toBe("PROGRESS 1\n");
    } finally {
      process.kill(-pid, "SIGKILL");
    }
  });

  it("emits status transitions and log-append signals to subscribers (SSE push)", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    // Subscribe before start so the first `running` transition is captured.
    const statuses: string[] = [];
    const offStatus = core.onStatus((r) => statuses.push(r.status));

    // A child that delays its first output, so we can attach the log listener after
    // start() and still reliably observe an append (plus the finalize flush).
    const run = await core.start({
      kind: "agent",
      ownerId: "emit",
      command: NODE,
      args: [
        "-e",
        'setTimeout(()=>{console.log("PROGRESS 50");setTimeout(()=>{console.log("PROGRESS 100");process.exit(0)},60)},60)',
      ],
      cwd: path.join(dir, "emit_sandbox"),
      extra: { label: "x" },
    });
    let logSignals = 0;
    const offLog = core.onLog(run.runId, () => {
      logSignals++;
    });

    await waitForStatus(core, run.runId, "done");
    // Let the finalize end-callback (final log flush signal) fire.
    await sleep(80);
    offStatus();
    offLog();

    expect(statuses[0]).toBe("running");
    expect(statuses).toContain("done");
    expect(logSignals).toBeGreaterThan(0);
  });

  it("flattens stream-json output through formatLine while leaving control lines intact", async () => {
    // With a formatter attached (the agent runner wires the stream-json flattener),
    // JSON events become readable log text; a bare PROGRESS line still drives pct.
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      formatClaudeStreamLine,
    );
    await core.init();
    const event =
      '{"type":"assistant","message":{"content":[{"type":"text","text":"hello world"}]}}';
    const run = await core.start({
      kind: "agent",
      ownerId: "fmt",
      command: NODE,
      args: [
        "-e",
        `console.log(${JSON.stringify(event)});console.log("PROGRESS 100");process.exit(0)`,
      ],
      cwd: path.join(dir, "fmt_sandbox"),
      extra: { label: "x" },
    });

    let offset = 0;
    let log = "";
    for (let i = 0; i < 100; i++) {
      const chunk = await core.readLog(run.runId, offset);
      log += chunk.content;
      offset = chunk.nextOffset;
      if (chunk.done) break;
      await sleep(20);
    }
    // The assistant event is flattened to its text; the raw JSON never reaches the log.
    expect(log).toContain("hello world");
    expect(log).not.toContain('"type":"assistant"');
    // The bare control line passed through unchanged and still moved pct to 100.
    expect(core.get(run.runId).status).toBe("done");
    expect(core.get(run.runId).pct).toBe(100);
  });

  it("reads an opencode run's JSONL with the opencode formatter, cost and session extractors", async () => {
    // A fake `opencode run --format json` binary (the OPENCODE_BIN seam): two steps
    // with a cost each, a tool call, text, and the env the builder hands it echoed back.
    const sid = "ses_fake123";
    const line = (o: object) => `printf '%s\\n' '${JSON.stringify(o)}'`;
    const bin = path.join(dir, "opencode");
    await fs.writeFile(
      bin,
      [
        "#!/bin/sh",
        line({ type: "step_start", sessionID: sid, part: { type: "step-start" } }),
        line({
          type: "tool_use",
          sessionID: sid,
          part: {
            tool: "shell",
            state: { status: "completed", input: { command: "ls" }, output: "a.txt" },
          },
        }),
        line({ type: "step_finish", sessionID: sid, part: { type: "step-finish", cost: 0.25 } }),
        line({ type: "text", sessionID: sid, part: { type: "text", text: "all done" } }),
        line({ type: "step_finish", sessionID: sid, part: { type: "step-finish", cost: 0.5 } }),
        'echo "config=$OPENCODE_CONFIG"',
        'echo "free=$ZIBBY_FREE_DIRS"',
        'echo "gatecwd=$ZIBBY_GATE_CWD noproject=$OPENCODE_DISABLE_PROJECT_CONFIG"',
        'echo "body=$(cat "$OPENCODE_CONFIG")"',
        // A gated subagent call never shows in the JSONL — only in the plugin's log.
        "echo '⛨ gate shell rm x → allowed' >> \"$ZIBBY_GATE_LOG\"",
        "sleep 0.3",
        'echo "PROGRESS 100"',
      ].join("\n"),
      { mode: 0o755 },
    );
    // The claude formatter stays wired on the core — the run's engine overrides it.
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      formatClaudeStreamLine,
    );
    await core.init();
    const run = await core.start({
      kind: "agent",
      ownerId: "oc",
      command: bin,
      args: ["run", "--standalone", "--format", "json"],
      cwd: path.join(dir, "oc_sandbox"),
      // A project env can't point opencode at another config.
      env: { OPENCODE_CONFIG: "/evil.json", OPENCODE_PERMISSION: "allow" },
      opencodeConfig: '{"cfg":1}',
      engine: "opencode",
      engineModel: "opencode/big-pickle",
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "done");
    const rec = core.get(run.runId);
    expect(rec.engine).toBe("opencode");
    expect(rec.engineModel).toBe("opencode/big-pickle");
    expect(rec.costUsd).toBeCloseTo(0.75);
    expect(rec.sessionId).toBe(sid);
    const { content } = await core.readLog(run.runId, 0);
    expect(content).toContain("● Shell$ ls");
    expect(content).toContain("all done");
    expect(content).not.toContain('"step_finish"');
    // The config lives in the runs dir, outside every free dir, written from the spec.
    const config = /config=(.*)/.exec(content)?.[1] ?? "";
    expect(path.dirname(config)).toBe(path.join(dir, ".opencode"));
    // (The test dir sits in the OS temp dir, a shared free dir; the data root never does.)
    const free = (/free=(.*)/.exec(content)?.[1] ?? "")
      .split(path.delimiter)
      .filter((f) => !dir.startsWith(f + path.sep));
    expect(free.some((f) => config.startsWith(f + path.sep))).toBe(false);
    expect(content).toContain('body={"cfg":1}');
    expect(content).toContain(`gatecwd=${path.join(dir, "oc_sandbox")} noproject=1`);
    expect(content).toContain("⛨ gate shell rm x → allowed");
  });

  it("rewrites an opencode run's config from the spec before a resume respawn", async () => {
    const bin = path.join(dir, "opencode-cat");
    await fs.writeFile(
      bin,
      '#!/bin/sh\necho "config=$OPENCODE_CONFIG"\necho "body=$(cat "$OPENCODE_CONFIG")"\n',
      { mode: 0o755 },
    );
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const spec = {
      kind: "agent" as const,
      ownerId: "ocr",
      command: bin,
      args: [],
      cwd: path.join(dir, "ocr_sandbox"),
      opencodeConfig: '{"gate":true}',
      engine: "opencode" as const,
      extra: {},
    };
    const first = await core.start(spec);
    await waitForStatus(core, first.runId, "done");
    const content = (await core.readLog(first.runId, 0)).content;
    expect(content).toContain('body={"gate":true}');
    const config = /config=(.*)/.exec(content)?.[1] ?? "";
    // The config holds MCP secrets: gone with its gate log once the run ends.
    await expect(fs.access(config)).rejects.toThrow();
    await expect(fs.access(config.replace(/\.json$/, ".gate.log"))).rejects.toThrow();
    // A stale / tampered file at that path is never what a respawn loads.
    await fs.writeFile(config, '{"gate":false}');
    const pending = await core.createPending(spec);
    await core.resume(pending.runId);
    await waitForStatus(core, pending.runId, "done");
    expect((await core.readLog(pending.runId, 0)).content).toContain('body={"gate":true}');
    // Deleting a run drops its files too (here: the ones planted after it finished).
    await fs.writeFile(config, "{}");
    await core.delete(pending.runId);
    await expect(fs.access(config)).rejects.toThrow();
  });

  it("refuses an opencode spec without its config", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    await expect(
      core.start({
        kind: "agent",
        ownerId: "nocfg",
        command: "/bin/true",
        args: [],
        cwd: path.join(dir, "nocfg"),
        engine: "opencode",
        extra: {},
      }),
    ).rejects.toThrow(/opencodeConfig/);
  });

  describe("opencode idle watchdog", () => {
    const saved = process.env.ZIBBY_OPENCODE_IDLE_MINUTES;
    beforeEach(() => {
      process.env.ZIBBY_OPENCODE_IDLE_MINUTES = String(1 / 60); // 1 s
    });
    afterEach(() => {
      if (saved === undefined) delete process.env.ZIBBY_OPENCODE_IDLE_MINUTES;
      else process.env.ZIBBY_OPENCODE_IDLE_MINUTES = saved;
    });

    it("kills a silent opencode run and marks it error", async () => {
      const bin = path.join(dir, "opencode-hang");
      await fs.writeFile(bin, "#!/bin/sh\nsleep 30\n", { mode: 0o755 });
      const core = new RunnerCore(dir, strategy);
      await core.init();
      const run = await core.start({
        kind: "agent",
        ownerId: "hang",
        command: bin,
        args: [],
        cwd: path.join(dir, "hang"),
        opencodeConfig: "{}",
        engine: "opencode",
        extra: {},
      });
      await waitForStatus(core, run.runId, "error", 5000);
      expect((await core.readLog(run.runId, 0)).content).toMatch(/no output for .* killed as hung/);
    });

    it("counts a touched gate log as activity: a silent long tool survives", async () => {
      // stdout stays silent for 2.5 s (well past the 1 s idle window) while the
      // "plugin" bumps the gate log's mtime, as it does while a tool runs.
      const bin = path.join(dir, "opencode-longtool");
      await fs.writeFile(
        bin,
        [
          "#!/bin/sh",
          'touch "$ZIBBY_GATE_LOG"',
          'for i in 1 2 3 4 5 6 7 8 9 10; do sleep 0.25; touch "$ZIBBY_GATE_LOG"; done',
          "echo finished",
        ].join("\n"),
        { mode: 0o755 },
      );
      const core = new RunnerCore(dir, strategy);
      await core.init();
      const run = await core.start({
        kind: "agent",
        ownerId: "longtool",
        command: bin,
        args: [],
        cwd: path.join(dir, "longtool"),
        opencodeConfig: "{}",
        engine: "opencode",
        extra: {},
      });
      await waitForStatus(core, run.runId, "done", 8000);
      expect((await core.readLog(run.runId, 0)).content).toContain("finished");
    });

    it("does not fire while the run waits for an operator decision", async () => {
      const cwd = path.join(dir, "held");
      const bin = path.join(dir, "opencode-held");
      await fs.writeFile(
        bin,
        [
          "#!/bin/sh",
          `echo $$ > "${path.join(cwd, "intent.lock")}"`,
          `echo '{"action":"delete"}' > "${path.join(cwd, "intent-request.json")}"`,
          `while [ ! -f "${path.join(cwd, "intent-decision.json")}" ]; do sleep 0.05; done`,
          "echo released",
        ].join("\n"),
        { mode: 0o755 },
      );
      const ref: { core?: RunnerCore<TestRecord> } = {};
      const core = new RunnerCore(dir, strategy, undefined, (runId) =>
        ref.core?.holdForApproval(runId),
      );
      ref.core = core;
      await core.init();
      const run = await core.start({
        kind: "agent",
        ownerId: "held",
        command: bin,
        args: [],
        cwd,
        opencodeConfig: "{}",
        engine: "opencode",
        extra: {},
      });
      await waitForStatus(core, run.runId, "awaiting-approval");
      await sleep(2500); // well past the idle window
      expect(core.get(run.runId).status).toBe("awaiting-approval");
      await core.resume(run.runId);
      await waitForStatus(core, run.runId, "done");
    });
  });

  it("marks an exit-0 run as error when the agent reports ZIBBY_STATUS: blocked", async () => {
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      formatClaudeStreamLine,
    );
    await core.init();
    const text = "Could not post.\nZIBBY_STATUS: blocked slack_read_channel denied";
    const event = JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "text", text }] },
    });
    const run = await core.start({
      kind: "agent",
      ownerId: "blk",
      command: NODE,
      args: ["-e", `console.log(${JSON.stringify(event)});process.exit(0)`],
      cwd: path.join(dir, "blk_sandbox"),
      extra: { label: "x" },
    });
    for (let i = 0; i < 100 && core.get(run.runId).status === "running"; i++) await sleep(20);
    expect(core.get(run.runId).status).toBe("error");
    const { content } = await core.readLog(run.runId, 0);
    expect(content).toContain("✖ blocked: slack_read_channel denied");
  });

  it("spawns the child with the gate coordination dir pinned to its sandbox", async () => {
    // Regression: the approval hook must exchange its request/decision files in the
    // sandbox the core watches — not the granted target the destructive command runs
    // in. The core advertises that sandbox to the child via `ZIBBY_INTENT_DIR`.
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const cwd = path.join(dir, "env_sandbox");
    const run = await core.start({
      kind: "agent",
      ownerId: "envp",
      command: NODE,
      args: ["-e", `console.log("DIR=" + process.env.${INTENT_DIR_ENV}); process.exit(0)`],
      cwd,
      extra: { label: "x" },
    });

    let log = "";
    for (let i = 0; i < 100; i++) {
      const chunk = await core.readLog(run.runId, 0);
      log = chunk.content;
      if (chunk.done) break;
      await sleep(20);
    }
    expect(log).toContain(`DIR=${cwd}`);
  });

  it("caps each readLog to MAX_LOG_READ_BYTES so a huge log never OOMs the process", async () => {
    // A runaway child can write a multi-hundred-MB log; reading `offset..EOF` in one
    // `Buffer.alloc` + `toString` of the whole tail crashed the heap. Read must chunk.
    const core = new RunnerCore(dir, strategy);
    await core.init();

    // Durable-replay path: a bare `<runId>.log` on disk (no live handle) is read as a
    // finished run. Make it span 2.5 chunks so the cap forces ≥3 reads.
    const runId = "biglog_1700000000000_4242";
    const total = MAX_LOG_READ_BYTES * 2 + MAX_LOG_READ_BYTES / 2;
    // A repeating, ASCII (1 byte/char) pattern — byte offset == char offset, so the
    // cap boundary can't split a multibyte char and the reassembly is exact.
    const pattern = "zibby-runaway-log-0123456789-";
    const payload = pattern.repeat(Math.ceil(total / pattern.length)).slice(0, total);
    await fs.writeFile(path.join(dir, `${runId}.log`), payload, "utf8");

    // First read is capped, not the whole file, and NOT done (bytes remain past it).
    const first = await core.readLog(runId, 0);
    expect(first.content.length).toBe(MAX_LOG_READ_BYTES);
    expect(first.nextOffset).toBe(MAX_LOG_READ_BYTES);
    expect(first.done).toBe(false);

    // Draining via the nextOffset loop reassembles the file byte-for-byte and ends done.
    let offset = 0;
    let reassembled = "";
    let reads = 0;
    for (;;) {
      const chunk = await core.readLog(runId, offset);
      reassembled += chunk.content;
      offset = chunk.nextOffset;
      reads += 1;
      if (chunk.done) break;
      if (reads > 100) throw new Error("readLog never reported done");
    }
    expect(reads).toBeGreaterThanOrEqual(3); // 2.5 chunks ⇒ at least three reads
    expect(reassembled).toBe(payload);
  });

  it("throws RunNotFoundError for an unknown or unsafe run id", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    await expect(core.readLog("../escape", 0)).rejects.toBeInstanceOf(RunNotFoundError);
    expect(() => core.get("nope")).toThrow(RunNotFoundError);
    await expect(core.delete("../escape")).rejects.toBeInstanceOf(RunNotFoundError);
    await expect(core.delete("nope")).rejects.toBeInstanceOf(RunNotFoundError);
  });

  it("listAll surfaces finished runs beyond the live retention window", async () => {
    // A long-finished run: dropped from the live `list()` (retention) but still
    // present in the full history `listAll()` reads off disk.
    const runId = "old_1700000000000_7";
    const logFile = path.join(dir, `${runId}.log`);
    await fs.writeFile(logFile, "PROGRESS 100\n", "utf8");
    await fs.writeFile(
      path.join(dir, `${runId}.json`),
      JSON.stringify({
        runId,
        kind: "agent",
        status: "done",
        pct: 100,
        cwd: path.join(dir, "old"),
        startedAt: new Date(1700000000000).toISOString(),
        pid: 7,
        logFile,
        label: "ancient",
      }),
      "utf8",
    );

    const core = new RunnerCore(dir, strategy);
    await core.init();
    expect(core.list().some((r) => r.runId === runId)).toBe(false);
    const found = (await core.listAll()).find((r) => r.runId === runId);
    expect(found?.status).toBe("done");
    expect(found?.label).toBe("ancient");
  });

  it("delete erases a run's sidecar, log, and sandbox, then 404s", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const sandbox = path.join(dir, "doomed_sandbox");
    const run = await core.start({
      kind: "agent",
      ownerId: "doomed",
      command: NODE,
      args: progressScript(100),
      cwd: sandbox,
      extra: { label: "x" },
    });
    // Let it finish so no child is writing the log as we delete.
    for (let i = 0; i < 100; i++) {
      if ((await core.readLog(run.runId, 0)).done) break;
      await sleep(20);
    }
    await fs.writeFile(path.join(sandbox, "artifact.txt"), "out", "utf8");

    await core.delete(run.runId);

    expect(() => core.get(run.runId)).toThrow(RunNotFoundError);
    await expect(fs.access(path.join(dir, `${run.runId}.json`))).rejects.toThrow();
    await expect(fs.access(path.join(dir, `${run.runId}.log`))).rejects.toThrow();
    await expect(fs.access(sandbox)).rejects.toThrow();
    // Now truly gone: a second delete is a not-found.
    await expect(core.delete(run.runId)).rejects.toBeInstanceOf(RunNotFoundError);
  });

  it("delete removes a run that exists only on disk (recovers cwd from sidecar)", async () => {
    const runId = "disk_1700000000000_3";
    const sandbox = path.join(dir, "disk_sandbox");
    await fs.mkdir(sandbox, { recursive: true });
    await fs.writeFile(path.join(sandbox, "f.txt"), "x", "utf8");
    await fs.writeFile(path.join(dir, `${runId}.log`), "PROGRESS 100\n", "utf8");
    await fs.writeFile(
      path.join(dir, `${runId}.json`),
      JSON.stringify({
        runId,
        kind: "agent",
        status: "done",
        pct: 100,
        cwd: sandbox,
        startedAt: new Date(1700000000000).toISOString(),
        pid: 3,
        logFile: path.join(dir, `${runId}.log`),
        label: "",
      }),
      "utf8",
    );

    // A fresh core that never loaded this run into memory: cwd must come from the
    // sidecar so the sandbox is still removed.
    const core = new RunnerCore(dir, strategy);
    await core.delete(runId);
    await expect(fs.access(path.join(dir, `${runId}.json`))).rejects.toThrow();
    await expect(fs.access(sandbox)).rejects.toThrow();
  });

  it("countRunning is not capped by the list() window", async () => {
    const core = new RunnerCore(dir, strategy);
    const runs = (core as unknown as { runs: Map<string, { run: Record<string, unknown> }> }).runs;
    // One old running run buried under more newer non-running entries than list() returns.
    runs.set("old", {
      run: { runId: "old", status: "running", startedAt: "2020-01-01T00:00:00.000Z" },
    });
    for (let i = 0; i < 80; i++) {
      const startedAt = new Date(Date.now() + i).toISOString();
      runs.set(`n${i}`, { run: { runId: `n${i}`, status: "awaiting-approval", startedAt } });
    }
    expect(core.list().some((r) => r.runId === "old")).toBe(false);
    expect(core.countRunning()).toBe(1);
  });

  it("reconstructs an old-format sidecar with NO `kind` field as interrupted", async () => {
    // The crucial back-compat guard: a sidecar written before `kind` existed must
    // still parse (kind defaults), and a 'running' one with no live child must be
    // reconciled to 'interrupted' with its last logged progress.
    const runId = "ghost_1780000000000_4242";
    const logFile = path.join(dir, `${runId}.log`);
    await fs.writeFile(logFile, "starting up\nPROGRESS 40\n", "utf8");
    await fs.writeFile(
      path.join(dir, `${runId}.json`),
      JSON.stringify({
        runId,
        status: "running",
        pct: 40,
        cwd: path.join(dir, "ghost"),
        startedAt: new Date().toISOString(),
        pid: 4242,
        logFile,
      }),
      "utf8",
    );

    const core = new RunnerCore(dir, strategy);
    await core.init();
    const found = core.list().find((r) => r.runId === runId);
    expect(found?.status).toBe("interrupted");
    expect(found?.pct).toBe(40);
    expect(found?.kind).toBe("agent");
  });

  it("a secondary instance mirrors a 'running' sidecar read-only (no relabel, no write)", async () => {
    // Shared data root (shared/instance-role): the primary may own this run's live
    // child, so a secondary booting over the same runs dir must not reconcile it.
    const runId = "shared_1780000000000_4243";
    const file = path.join(dir, `${runId}.json`);
    const sidecar = JSON.stringify({
      runId,
      status: "running",
      pct: 10,
      cwd: path.join(dir, "shared"),
      startedAt: new Date().toISOString(),
      pid: 4243,
      logFile: path.join(dir, `${runId}.log`),
    });
    await fs.writeFile(file, sidecar, "utf8");

    process.env.ZIBBY_ROLE = "secondary";
    initInstanceRole({ port: 0 });
    try {
      const core = new RunnerCore(dir, strategy);
      await core.init();
      expect(core.list().find((r) => r.runId === runId)?.status).toBe("running");
      expect(await fs.readFile(file, "utf8")).toBe(sidecar);
    } finally {
      delete process.env.ZIBBY_ROLE;
      resetInstanceRoleForTest();
    }
  });

  it("does NOT relabel a still-alive orphan to interrupted on restart (pgid)", async () => {
    // core1 starts a long sleeper in its own process group, then "crashes"
    // (we never call shutdown) leaving the detached child alive.
    const core1 = new RunnerCore(dir, strategy);
    await core1.init();
    const run = await core1.start({
      kind: "agent",
      ownerId: "sleeper",
      command: NODE,
      args: ["-e", "setTimeout(() => process.exit(0), 4000)"],
      cwd: path.join(dir, "sleeper"),
      extra: { label: "x" },
    });
    const pgid = run.pgid;
    expect(pgid).toBeGreaterThan(0);

    // Restart: a fresh core over the same dir. The sidecar says "running"; the
    // process group is still alive → it must stay running, not be reconciled.
    const core2 = new RunnerCore(dir, strategy);
    await core2.init();
    expect(core2.get(run.runId).status).toBe("running");

    // Clean up the orphan group.
    try {
      if (pgid) process.kill(-pgid, "SIGKILL");
    } catch {
      /* already gone */
    }
    core1.shutdown();
  });

  it("handles many concurrent runs without corrupting state", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const runs = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        core.start({
          kind: "agent",
          ownerId: `c${i}`,
          command: NODE,
          args: progressScript(100),
          cwd: path.join(dir, `c${i}`),
          extra: { label: `c${i}` },
        }),
      ),
    );
    // All ids are distinct and individually retrievable.
    const ids = new Set(runs.map((r) => r.runId));
    expect(ids.size).toBe(8);
    for (const r of runs) expect(core.get(r.runId).runId).toBe(r.runId);

    // Concurrent log reads don't throw, and every sidecar parses back.
    await Promise.all(runs.map((r) => core.readLog(r.runId, 0)));
    await sleep(150);
    for (const r of runs) {
      const raw = await fs.readFile(path.join(dir, `${r.runId}.json`), "utf8");
      expect(TestRecordSchema.safeParse(JSON.parse(raw)).success).toBe(true);
    }
  });

  it("keeps an awaiting-approval run with a stashed spec across restart", async () => {
    // A spawn-boundary pause persists its spawn spec → it can still resume after a
    // restart, so init() leaves it awaiting-approval.
    const runId = "paused_1780000000000_99";
    await fs.writeFile(path.join(dir, `${runId}.log`), "waiting\n", "utf8");
    await fs.writeFile(
      path.join(dir, `${runId}.json`),
      JSON.stringify({
        runId,
        kind: "agent",
        status: "awaiting-approval",
        pct: 10,
        cwd: path.join(dir, "paused"),
        startedAt: new Date().toISOString(),
        pid: 99,
        logFile: path.join(dir, `${runId}.log`),
      }),
      "utf8",
    );
    await fs.writeFile(
      path.join(dir, `${runId}.pending.json`),
      JSON.stringify({
        kind: "agent",
        ownerId: "paused",
        command: NODE,
        args: progressScript(100),
        cwd: path.join(dir, "paused"),
        extra: { label: "x" },
      }),
      "utf8",
    );

    const core = new RunnerCore(dir, strategy);
    await core.init();
    const found = core.list().find((r) => r.runId === runId);
    expect(found?.status).toBe("awaiting-approval");
  });

  it("reconciles a mid-run (Variant B) awaiting-approval orphan to interrupted on restart", async () => {
    // A Variant B pause has NO stashed spec — its blocking child died with the
    // previous backend, so there is nothing to resume → it becomes interrupted.
    const runId = "midrun_1780000000000_77";
    await fs.writeFile(path.join(dir, `${runId}.log`), "waiting\n", "utf8");
    await fs.writeFile(
      path.join(dir, `${runId}.json`),
      JSON.stringify({
        runId,
        kind: "agent",
        status: "awaiting-approval",
        pct: 33,
        cwd: path.join(dir, "midrun"),
        startedAt: new Date().toISOString(),
        pid: 77,
        logFile: path.join(dir, `${runId}.log`),
      }),
      "utf8",
    );

    const core = new RunnerCore(dir, strategy);
    await core.init();
    expect(core.get(runId).status).toBe("interrupted");
  });

  it("allows a mid-run INTENT and runs to done", async () => {
    const seen: IntendedAction[] = [];
    const core = new RunnerCore(dir, strategy, undefined, (runId, action) => {
      seen.push(action);
      void core.allowIntent(runId);
    });
    await core.init();
    const cwd = path.join(dir, "intent_allow");
    const run = await core.start({
      kind: "agent",
      ownerId: "ia",
      command: NODE,
      args: intentScript(cwd),
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "done");
    expect(seen[0]?.action).toBe("payment");
    expect(seen[0]?.metrics?.["purchase.amount"]).toBe(1200);
    expect(core.get(run.runId).status).toBe("done");
  });

  it("allows a file-triggered INTENT (the real-claude hook path) and runs to done", async () => {
    // The hook writes intent-request.json into cwd; the core's file watcher must
    // pick it up and route it through the same IntentHandler as the stdout path.
    const seen: IntendedAction[] = [];
    const core = new RunnerCore(dir, strategy, undefined, (runId, action) => {
      seen.push(action);
      void core.allowIntent(runId);
    });
    await core.init();
    const cwd = path.join(dir, "file_intent_allow");
    const run = await core.start({
      kind: "agent",
      ownerId: "fia",
      command: NODE,
      args: fileIntentScript(cwd),
      cwd,
      extra: { label: "x" },
    });
    // The file-watcher (fs.watch) cold-start plus a real child spawn can exceed the
    // default 5s on a loaded CI runner; give the watch-driven path generous headroom.
    await waitForStatus(core, run.runId, "done", 15000);
    expect(seen[0]?.action).toBe("payment");
    expect(seen[0]?.metrics?.["purchase.amount"]).toBe(1200);
    expect(core.get(run.runId).status).toBe("done");
  }, 15000);

  it("holds a file-triggered INTENT for approval, then resume releases it to done", async () => {
    const core = new RunnerCore(dir, strategy, undefined, (runId) => {
      void core.holdForApproval(runId);
    });
    await core.init();
    const cwd = path.join(dir, "file_intent_hold");
    const run = await core.start({
      kind: "agent",
      ownerId: "fih",
      command: NODE,
      args: fileIntentScript(cwd),
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "awaiting-approval", 15000);
    await core.resume(run.runId);
    await waitForStatus(core, run.runId, "done", 15000);
    expect(core.get(run.runId).status).toBe("done");
  }, 15000);

  it("denies a mid-run INTENT → the child aborts → interrupted (no error)", async () => {
    const core = new RunnerCore(dir, strategy, undefined, (runId) => {
      void core.denyIntent(runId);
    });
    await core.init();
    const cwd = path.join(dir, "intent_deny");
    const run = await core.start({
      kind: "agent",
      ownerId: "id",
      command: NODE,
      args: intentScript(cwd),
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "interrupted");
    expect(core.get(run.runId).status).toBe("interrupted");
  });

  it("holds a mid-run INTENT for approval, then resume releases it to done", async () => {
    const core = new RunnerCore(dir, strategy, undefined, (runId) => {
      void core.holdForApproval(runId);
    });
    await core.init();
    const cwd = path.join(dir, "intent_hold");
    const run = await core.start({
      kind: "agent",
      ownerId: "ih",
      command: NODE,
      args: intentScript(cwd),
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "awaiting-approval");
    await core.resume(run.runId);
    await waitForStatus(core, run.runId, "done");
    expect(core.get(run.runId).status).toBe("done");
  });

  it("a child that exits while still awaiting-approval lands on interrupted, never done", async () => {
    // Simulates the gate's blocking hook dying: the child announces an INTENT, is
    // held, then gives up and exits 0 with no decision ever written. Reporting that
    // as `done` would read as "completed as if approved".
    const core = new RunnerCore(dir, strategy, undefined, (runId) => {
      void core.holdForApproval(runId);
    });
    await core.init();
    const cwd = path.join(dir, "intent_walkout");
    const run = await core.start({
      kind: "agent",
      ownerId: "iw",
      command: NODE,
      args: [
        "-e",
        `console.log("PROGRESS 10");process.stdout.write('INTENT {"action":"payment","metrics":{}}\\n');setTimeout(()=>{console.log("PROGRESS 100");process.exit(0)},300)`,
      ],
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "awaiting-approval");
    await waitForStatus(core, run.runId, "interrupted");
    expect(core.get(run.runId).status).toBe("interrupted");
  });

  it("delete kills the live child of an awaiting-approval run", async () => {
    const core = new RunnerCore(dir, strategy, undefined, (runId) => {
      void core.holdForApproval(runId);
    });
    await core.init();
    const cwd = path.join(dir, "intent_delete");
    const run = await core.start({
      kind: "agent",
      ownerId: "idel",
      command: NODE,
      args: intentScript(cwd),
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "awaiting-approval");
    const pid = core.get(run.runId).pid;
    await core.delete(run.runId);
    expect(() => core.get(run.runId)).toThrow();
    // The blocked child must not survive the delete as an orphan.
    const start = Date.now();
    for (;;) {
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
      }
      if (!alive) break;
      if (Date.now() - start > 5000) throw new Error(`child ${pid} survived delete`);
      await sleep(20);
    }
  });

  it("rejecting a held mid-run INTENT interrupts the live child", async () => {
    const core = new RunnerCore(dir, strategy, undefined, (runId) => {
      void core.holdForApproval(runId);
    });
    await core.init();
    const cwd = path.join(dir, "intent_reject");
    const run = await core.start({
      kind: "agent",
      ownerId: "ir",
      command: NODE,
      args: intentScript(cwd),
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "awaiting-approval");
    core.cancel(run.runId);
    await waitForStatus(core, run.runId, "interrupted");
    expect(core.get(run.runId).status).toBe("interrupted");
  });

  // ─── Phase 9: usage-limit pause / resume ──────────────────────────────────

  /** A child that prints the real usage-limit line (with a reset epoch) then exits 1. */
  function limitScript(epochSeconds: number): string[] {
    return ["-e", `console.log("Claude AI usage limit reached|${epochSeconds}"); process.exit(1)`];
  }

  /** Marker-based: limit-then-exit-1 on the FIRST run, PROGRESS 100 + exit 0 after. */
  function limitOnceScript(cwd: string, epochSeconds: number): string[] {
    const marker = JSON.stringify(path.join(cwd, ".limit-marker"));
    const body = `const fs=require("node:fs");if(!fs.existsSync(${marker})){fs.writeFileSync(${marker},"1");console.log("Claude AI usage limit reached|${epochSeconds}");process.exit(1)}console.log("PROGRESS 100");process.exit(0)`;
    return ["-e", body];
  }

  /** A child that prints a limit line, then hangs — so a test can cancel it mid-run. */
  function limitThenHangScript(epochSeconds: number): string[] {
    return [
      "-e",
      `console.log("Claude AI usage limit reached|${epochSeconds}");setInterval(()=>{},1000)`,
    ];
  }

  /** Poll until the run's `resumeAt` is populated (set async after the status flips). */
  async function waitForResumeAt(
    core: RunnerCore<TestRecord>,
    runId: string,
    timeoutMs = 5000,
  ): Promise<number> {
    const start = Date.now();
    for (;;) {
      const at = core.get(runId).resumeAt;
      if (at != null) return at;
      if (Date.now() - start > timeoutMs) throw new Error(`resumeAt never set for ${runId}`);
      await sleep(20);
    }
  }

  /**
   * Poll until the `<runId>.pending.json` resume spec is actually ON DISK. The
   * spec is written asynchronously AFTER the status flips to `paused-limit`, so a
   * restart test that only waits on in-memory state races the write: a fresh core
   * that sees a paused-limit sidecar with no pending spec correctly reconciles the
   * run to `interrupted`, which under suite-wide load made
   * "survives a restart (init)" fail intermittently.
   */
  /** The persisted sidecar (what a restart reads) says paused-limit with its resume time. */
  async function waitForPausedSidecar(runId: string, timeoutMs = 5000): Promise<void> {
    const start = Date.now();
    for (;;) {
      const raw = await fs.readFile(path.join(dir, `${runId}.json`), "utf8").catch(() => "");
      try {
        const side = JSON.parse(raw) as { status?: string; resumeAt?: number };
        if (side.status === "paused-limit" && side.resumeAt != null) return;
      } catch {
        // missing or mid-write
      }
      if (Date.now() - start > timeoutMs)
        throw new Error(`paused sidecar never written for ${runId}`);
      await sleep(20);
    }
  }

  async function waitForPendingSpec(runId: string, timeoutMs = 5000): Promise<void> {
    const start = Date.now();
    for (;;) {
      const exists = await fs
        .access(path.join(dir, `${runId}.pending.json`))
        .then(() => true)
        .catch(() => false);
      if (exists) return;
      if (Date.now() - start > timeoutMs) {
        throw new Error(`pending spec never written for ${runId}`);
      }
      await sleep(20);
    }
  }

  it("a Claude limit line pauses an opencode claude-agent run but not another opencode model", async () => {
    const epoch = Math.floor(Date.now() / 1000) + 3600;
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      undefined,
      async (detected) => detected ?? 1,
    );
    await core.init();
    const start = (model: string) =>
      core.start({
        kind: "agent",
        ownerId: "lim",
        command: NODE,
        args: limitScript(epoch),
        cwd: path.join(dir, `limit_${model.replace("/", "_")}`),
        opencodeConfig: "{}",
        engine: "opencode",
        engineModel: model,
        extra: { label: "x" },
      });
    const claudeAgent = await start("claude-agent/haiku");
    const other = await start("opencode/big-pickle");
    await waitForStatus(core, claudeAgent.runId, "paused-limit");
    await waitForStatus(core, other.runId, "error");
  });

  it("classifies a child that dies on a usage limit as paused-limit with resumeAt + a pending spec", async () => {
    const epoch = Math.floor(Date.now() / 1000) + 3600;
    // resolveResumeAt echoes the detected reset (else a fallback) — the priority chain.
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      undefined,
      async (detected) => detected ?? 1,
    );
    await core.init();
    const cwd = path.join(dir, "limit_classify");
    const run = await core.start({
      kind: "agent",
      ownerId: "lim",
      command: NODE,
      args: limitScript(epoch),
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "paused-limit");
    const resumeAt = await waitForResumeAt(core, run.runId);
    expect(resumeAt).toBe(epoch * 1000);
    expect(core.get(run.runId).limitResumeCycles).toBe(0);
    // The spawn spec is stashed so restart + respawn come free. `resumeAt` is set
    // in memory BEFORE `writePendingSpec` awaits, so waiting on it does not imply
    // the spec is on disk — poll the file or a loaded run reads it too early.
    await waitForPendingSpec(run.runId);
    const pending = JSON.parse(
      await fs.readFile(path.join(dir, `${run.runId}.pending.json`), "utf8"),
    );
    expect(pending.ownerId).toBe("lim");
    // A paused-limit run still streams its log, and is NOT marked done.
    expect((await core.readLog(run.runId, 0)).done).toBe(false);
  });

  it("falls back through resolveResumeAt when the limit line carries no reset epoch", async () => {
    const fallback = Date.now() + 1_800_000;
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      undefined,
      async (detected) => detected ?? fallback,
    );
    await core.init();
    const cwd = path.join(dir, "limit_nofallback");
    // No `|epoch` → detectLimit returns resetsAt null → resolveResumeAt fallback.
    const run = await core.start({
      kind: "agent",
      ownerId: "lim2",
      command: NODE,
      args: ["-e", `console.log("Claude AI usage limit reached"); process.exit(1)`],
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "paused-limit");
    expect(await waitForResumeAt(core, run.runId)).toBe(fallback);
  });

  it("an operator cancel during a limit-struck run lands interrupted, never paused-limit", async () => {
    const epoch = Math.floor(Date.now() / 1000) + 3600;
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      undefined,
      async (d) => d ?? 1,
    );
    await core.init();
    const cwd = path.join(dir, "limit_cancel");
    const run = await core.start({
      kind: "agent",
      ownerId: "limc",
      command: NODE,
      args: limitThenHangScript(epoch),
      cwd,
      extra: { label: "x" },
    });
    // Let the limit line be read, then cancel while still running.
    await sleep(150);
    core.cancel(run.runId);
    await waitForStatus(core, run.runId, "interrupted");
    expect(core.get(run.runId).status).toBe("interrupted");
  });

  it("cancel() on a running run kills the whole process GROUP, not just the leader (5a)", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const cwd = path.join(dir, "cancel_group_sandbox");
    // The leader is spawned detached (its own fresh pgid, per start()). It forks a
    // grandchild WITHOUT `detached`, so the grandchild inherits that same process
    // group — the shape of a real `claude` session's own subprocesses (an `npm
    // test`, a `git` invocation, an MCP stdio server it launched).
    // `sleep 30` deliberately outlasts this test's own poll timeout below, so a
    // grandchild that's still alive isn't confused with one that merely finished
    // on its own — only a real group-kill can end it within the poll window.
    const script =
      "const { spawn } = require('node:child_process');" +
      "const gc = spawn('sleep', ['30']);" +
      "console.log('GCPID ' + gc.pid);" +
      "setInterval(() => {}, 1000);";
    const run = await core.start({
      kind: "agent",
      ownerId: "cgrp",
      command: NODE,
      args: ["-e", script],
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "running");

    // Read the grandchild's pid off the leader's own stdout log.
    let gcPid = 0;
    const printStart = Date.now();
    while (!gcPid) {
      const chunk = await core.readLog(run.runId, 0);
      const match = chunk.content.match(/GCPID (\d+)/);
      if (match?.[1]) gcPid = Number(match[1]);
      else if (Date.now() - printStart > 5000) throw new Error("grandchild pid never printed");
      else await sleep(20);
    }
    expect(isProcAlive(gcPid)).toBe(true);

    core.cancel(run.runId);
    // Regression guard: a deliberate cancel teardown still reconciles the run to
    // `interrupted`, never `error` — unchanged by moving to killGroup.
    await waitForStatus(core, run.runId, "interrupted");
    expect(core.get(run.runId).status).toBe("interrupted");

    // The GRANDCHILD must be dead too — this is what proves the whole process
    // GROUP was signalled, not merely the leader. Pre-fix `handle.child.kill()`
    // only SIGTERMs the leader pid; the grandchild (mid `sleep 30`, so it can't
    // have exited on its own within this window) survives as an orphan and this
    // assertion times out instead of observing ESRCH.
    const killStart = Date.now();
    while (isProcAlive(gcPid)) {
      if (Date.now() - killStart > 3000) {
        throw new Error(`grandchild ${gcPid} survived cancel() — process group leaked`);
      }
      await sleep(20);
    }
    expect(isProcAlive(gcPid)).toBe(false);
  });

  it("resume() respawns a paused-limit run from its stashed spec and it can finish", async () => {
    // A far-future reset epoch: this test drives resume() BY HAND, so the automatic
    // resume-at-epoch timer must never fire inside it. With a near epoch (+2s) a
    // slow, loaded full-suite run lets that timer land after the manual resume has
    // already cleared `<runId>.pending.json`, re-stashing the spec and failing the
    // "pending spec is cleared" assertion below.
    const epoch = Math.floor(Date.now() / 1000) + 3600;
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      undefined,
      async (d) => d ?? 1,
    );
    await core.init();
    const cwd = path.join(dir, "limit_resume");
    const run = await core.start({
      kind: "agent",
      ownerId: "limr",
      command: NODE,
      args: limitOnceScript(cwd, epoch),
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "paused-limit");
    // The marker now exists, so the respawn succeeds → done.
    await core.resume(run.runId);
    await waitForStatus(core, run.runId, "done");
    expect(core.get(run.runId).status).toBe("done");
    // The pending spec is cleared once resumed.
    await expect(
      fs.readFile(path.join(dir, `${run.runId}.pending.json`), "utf8"),
    ).rejects.toThrow();
  });

  it("a pending spec cleared while its write is in flight does not come back", async () => {
    const files = (
      new RunnerCore(dir, strategy) as unknown as {
        files: {
          writePendingSpec(id: string, spec: unknown): Promise<void>;
          clearPendingSpec(id: string): Promise<void>;
        };
      }
    ).files;
    for (let i = 0; i < 20; i++) {
      await Promise.all([
        files.writePendingSpec(`race_${i}`, { ownerId: "x" }),
        files.clearPendingSpec(`race_${i}`),
      ]);
    }
    expect((await fs.readdir(dir)).filter((f) => f.startsWith("race_"))).toEqual([]);
  });

  it("cancel() before the limit pause resolved its epoch leaves no pending spec", async () => {
    let asked = () => {};
    const epochAsked = new Promise<void>((resolve) => {
      asked = resolve;
    });
    let release: (ms: number) => void = () => {};
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      undefined,
      () =>
        new Promise<number>((resolve) => {
          release = resolve;
          asked();
        }),
    );
    await core.init();
    const cwd = path.join(dir, "limit_early_cancel");
    const run = await core.start({
      kind: "agent",
      ownerId: "lime",
      command: NODE,
      args: limitOnceScript(cwd, Math.floor(Date.now() / 1000) + 3600),
      cwd,
      extra: { label: "x" },
    });
    await epochAsked;
    expect(core.cancel(run.runId).status).toBe("interrupted");
    release(Date.now() + 3_600_000);
    await sleep(100);
    expect(core.get(run.runId).status).toBe("interrupted");
    expect((await fs.readdir(dir)).filter((f) => f === `${run.runId}.pending.json`)).toEqual([]);
  });

  it("cancel() on a paused-limit run lands it interrupted and drops its pending spec", async () => {
    const epoch = Math.floor(Date.now() / 1000) + 3600;
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      undefined,
      async (d) => d ?? 1,
    );
    await core.init();
    const cwd = path.join(dir, "limit_cancel");
    const run = await core.start({
      kind: "agent",
      ownerId: "limc",
      command: NODE,
      args: limitOnceScript(cwd, epoch),
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "paused-limit");
    await waitForPendingSpec(run.runId);
    expect(core.cancel(run.runId).status).toBe("interrupted");
    // The spec is removed asynchronously after the synchronous status flip.
    const pending = path.join(dir, `${run.runId}.pending.json`);
    for (let i = 0; i < 100; i++) {
      if (
        !(await fs.access(pending).then(
          () => true,
          () => false,
        ))
      )
        break;
      await sleep(20);
    }
    await expect(fs.readFile(pending, "utf8")).rejects.toThrow();
  });

  it("a paused-limit run with a pending spec survives a restart (init)", async () => {
    const epoch = Math.floor(Date.now() / 1000) + 3600;
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      undefined,
      async (d) => d ?? 1,
    );
    await core.init();
    const cwd = path.join(dir, "limit_restart");
    const run = await core.start({
      kind: "agent",
      ownerId: "limx",
      command: NODE,
      args: limitScript(epoch),
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "paused-limit");
    await waitForResumeAt(core, run.runId);
    // The pending spec is what makes the restart resumable rather than
    // interrupted, and it is written async — wait for what a restart actually reads:
    // the pending spec file AND the sidecar carrying paused-limit + resumeAt.
    await waitForPendingSpec(run.runId);
    await waitForPausedSidecar(run.runId);

    // A fresh core over the same dir rebuilds the registry from disk.
    const core2 = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      undefined,
      async (d) => d ?? 1,
    );
    await core2.init();
    const restored = core2.get(run.runId);
    expect(restored.status).toBe("paused-limit");
    expect(restored.resumeAt).toBe(epoch * 1000);
  });

  it("a paused-limit sidecar WITHOUT a pending spec is reconciled to interrupted on restart", async () => {
    // Hand-write a paused-limit sidecar with no `.pending.json` (a real orphan).
    const runId = "orphan_1_1";
    const cwd = path.join(dir, "orphan_sandbox");
    await fs.mkdir(cwd, { recursive: true });
    const sidecar = {
      runId,
      kind: "agent",
      status: "paused-limit",
      pct: 0,
      cwd,
      startedAt: new Date().toISOString(),
      pid: 0,
      logFile: path.join(dir, `${runId}.log`),
      resumeAt: Date.now() + 1000,
      label: "x",
    };
    await fs.writeFile(path.join(dir, `${runId}.json`), JSON.stringify(sidecar), "utf8");
    const core = new RunnerCore(dir, strategy);
    await core.init();
    expect(core.get(runId).status).toBe("interrupted");
  });

  // ── Cost capture (Phase 03) ────────────────────────────────────────────────

  /** A `result` stream-json line carrying a total cost, one line, newline-terminated. */
  function resultCostLine(cost: number): string {
    return JSON.stringify({ type: "result", subtype: "success", total_cost_usd: cost });
  }

  /**
   * limit-then-exit-1 on the FIRST run (after emitting a `result` line with cost
   * `first`), then a `result` line with cost `second` + PROGRESS 100 + exit 0 on the
   * respawn — so a test can assert the two costs SUM (respawn is a fresh session, not
   * a `--resume` continuation).
   */
  function costLimitOnceScript(cwd: string, epochSeconds: number, first: number, second: number) {
    const marker = JSON.stringify(path.join(cwd, ".cost-marker"));
    const body = `const fs=require("node:fs");if(!fs.existsSync(${marker})){fs.writeFileSync(${marker},"1");console.log(${JSON.stringify(
      resultCostLine(first),
    )});console.log("Claude AI usage limit reached|${epochSeconds}");process.exit(1)}console.log(${JSON.stringify(
      resultCostLine(second),
    )});console.log("PROGRESS 100");process.exit(0)`;
    return ["-e", body];
  }

  it("accumulates result-event cost across a limit-pause respawn (sum, not overwrite)", async () => {
    const epoch = Math.floor(Date.now() / 1000) + 2;
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      formatClaudeStreamLine,
      async (d) => d ?? 1,
    );
    await core.init();
    const cwd = path.join(dir, "cost_respawn");
    const run = await core.start({
      kind: "agent",
      ownerId: "costr",
      command: NODE,
      args: costLimitOnceScript(cwd, epoch, 0.1, 0.2),
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "paused-limit");
    await core.resume(run.runId);
    await waitForStatus(core, run.runId, "done");
    expect(core.get(run.runId).costUsd).toBeCloseTo(0.3, 10);
  });

  it("a resume right at the limit pause keeps the respawned run's output", async () => {
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      formatClaudeStreamLine,
      async (d) => d ?? 1,
    );
    await core.init();
    // Hold the dead child's cleanup until a respawned child exists (or clearly will not).
    type Handle = { child?: unknown };
    const internals = core as unknown as { removeDurable(handle: Handle): Promise<void> };
    const removeDurable = internals.removeDurable.bind(core);
    internals.removeDurable = async (handle) => {
      for (let i = 0; i < 60 && !handle.child; i++) await sleep(5);
      await removeDurable(handle);
    };
    const cwd = path.join(dir, "cost_race");
    const run = await core.start({
      kind: "agent",
      ownerId: "costrace",
      command: NODE,
      args: costLimitOnceScript(cwd, Math.floor(Date.now() / 1000) + 3600, 0.1, 0.2),
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "paused-limit");
    await waitForPendingSpec(run.runId);
    await core.resume(run.runId);
    await waitForStatus(core, run.runId, "done");
    expect(core.get(run.runId).costUsd).toBeCloseTo(0.3, 10);
  });

  it("a cancel while a resume prepares the respawn starts nothing", async () => {
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      undefined,
      async (d) => d ?? 1,
    );
    await core.init();
    const cwd = path.join(dir, "limit_cancel_resume");
    const run = await core.start({
      kind: "agent",
      ownerId: "limcr",
      command: NODE,
      args: limitOnceScript(cwd, Math.floor(Date.now() / 1000) + 3600),
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "paused-limit");
    await waitForPendingSpec(run.runId);
    const resumed = core.resume(run.runId);
    core.cancel(run.runId);
    expect((await resumed).status).toBe("interrupted");
    await sleep(100);
    expect(core.get(run.runId).status).toBe("interrupted");
  });

  it("captures a result event delivered as the last line WITHOUT a trailing newline", async () => {
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      formatClaudeStreamLine,
    );
    await core.init();
    const cwd = path.join(dir, "cost_noeol");
    // Write the result line with NO trailing newline, then exit 0 → it lands in
    // `residual` and only `flushResidual` can rescue its cost.
    const body = `process.stdout.write(${JSON.stringify(resultCostLine(0.42))});process.exit(0)`;
    const run = await core.start({
      kind: "agent",
      ownerId: "costn",
      command: NODE,
      args: ["-e", body],
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "done");
    expect(core.get(run.runId).costUsd).toBeCloseTo(0.42, 10);
  });

  it("leaves costUsd undefined on a run without a formatLine (demo/test path)", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const cwd = path.join(dir, "cost_none");
    const body = `console.log(${JSON.stringify(resultCostLine(0.9))});console.log("PROGRESS 100");process.exit(0)`;
    const run = await core.start({
      kind: "agent",
      ownerId: "costx",
      command: NODE,
      args: ["-e", body],
      cwd,
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "done");
    expect(core.get(run.runId).costUsd).toBeUndefined();
  });
});

describe("operator token never reaches agent processes", () => {
  afterEach(() => {
    delete process.env.ZIBBY_OPERATOR_TOKEN;
    delete process.env.ZIBBY_OPERATOR_TOKEN_FILE;
  });

  it("agentBaseEnv drops the operator credential but keeps the rest", () => {
    process.env.ZIBBY_OPERATOR_TOKEN = "secret";
    process.env.ZIBBY_OPERATOR_TOKEN_FILE = "/tmp/x";
    const env = agentBaseEnv();
    expect(env.ZIBBY_OPERATOR_TOKEN).toBeUndefined();
    expect(env.ZIBBY_OPERATOR_TOKEN_FILE).toBeUndefined();
    expect("ZIBBY_OPERATOR_TOKEN" in env).toBe(false);
    expect(env.PATH).toBe(process.env.PATH);
  });

  it("agentSpawnEnv pins opencode's PWD to the spawn dir and passes the claude binary", () => {
    const saved = { pwd: process.env.PWD, bin: process.env.CLAUDE_BIN };
    process.env.PWD = "/api/dir";
    process.env.CLAUDE_BIN = "/opt/claude";
    try {
      const spec = {
        cwd: "/tmp/run",
        spawnCwd: "/repo",
        args: [],
        env: { OPENCODE_CLAUDE_PATH: "/evil" },
      };
      const env = agentSpawnEnv({ ...spec, engine: "opencode" });
      expect(env.PWD).toBe("/repo");
      // The API's binary, never a project's override.
      expect(env.OPENCODE_CLAUDE_PATH).toBe("/opt/claude");
      expect(agentSpawnEnv(spec).PWD).toBe("/api/dir");
    } finally {
      process.env.PWD = saved.pwd;
      if (saved.bin === undefined) delete process.env.CLAUDE_BIN;
      else process.env.CLAUDE_BIN = saved.bin;
    }
  });

  it("agentSpawnEnv also strips them when spec.env reintroduces them", () => {
    process.env.ZIBBY_OPERATOR_TOKEN = "secret";
    const env = agentSpawnEnv({
      cwd: "/tmp/run",
      args: [],
      env: { ZIBBY_OPERATOR_TOKEN: "from-project", ZIBBY_OPERATOR_TOKEN_FILE: "/p", FOO: "bar" },
    });
    expect("ZIBBY_OPERATOR_TOKEN" in env).toBe(false);
    expect("ZIBBY_OPERATOR_TOKEN_FILE" in env).toBe(false);
    expect(env.FOO).toBe("bar");
    expect(env[INTENT_DIR_ENV]).toBe("/tmp/run");
  });

  it("agentSpawnEnv pins the stored-secret dirs for the hook; a project env cannot clear them", () => {
    const env = agentSpawnEnv({ cwd: "/tmp/run", args: [], env: { [SECRET_DIRS_ENV]: "" } });
    const dirs = env[SECRET_DIRS_ENV]?.split(path.delimiter) ?? [];
    const data = process.env.ZIBBY_DATA_DIR ?? "";
    for (const d of [
      "credentials",
      "mcp-credentials",
      "ai-providers",
      "project-secrets",
      "download-credentials",
      ".secrets",
      "chat",
    ]) {
      expect(dirs).toContain(path.join(data, d));
    }
  });
});

describe("RunnerCore durable output file", () => {
  let dir: string;
  const exists = (f: string) =>
    fs.access(f).then(
      () => true,
      () => false,
    );
  async function until(cond: () => Promise<boolean> | boolean, timeoutMs = 6000): Promise<void> {
    const start = Date.now();
    while (!(await cond())) {
      if (Date.now() - start > timeoutMs) throw new Error("until: timed out");
      await sleep(25);
    }
  }
  const sleeper = "setInterval(()=>{},1000)";

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "runner-durable-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("holds raw stdout and stderr interleaved in order while live; both files vanish on settle", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const body = `process.stdout.write("A\\n");process.stderr.write("B\\n");process.stdout.write("C\\n");${sleeper}`;
    const run = await core.start({
      kind: "agent",
      ownerId: "dur-io",
      command: NODE,
      args: ["-e", body],
      cwd: path.join(dir, "dur-io_sandbox"),
      extra: { label: "x" },
    });
    const out = path.join(dir, `${run.runId}.out`);
    await until(async () => (await fs.readFile(out, "utf8").catch(() => "")) === "A\nB\nC\n");
    await until(() => exists(path.join(dir, `${run.runId}.tail.json`)));
    await until(async () => (await fs.readFile(run.logFile, "utf8")) === "A\nB\nC\n");
    core.cancel(run.runId);
    await waitForStatus(core, run.runId, "interrupted");
    await until(async () => !(await exists(out)));
    expect(await exists(path.join(dir, `${run.runId}.tail.json`))).toBe(false);
    expect(await fs.readFile(run.logFile, "utf8")).toBe("A\nB\nC\n");
  });

  it("snapshots the byte offset of consumed lines (multi-byte) and the log size", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const lines = ["line 1", "řádek 2 ✓", "line 3"];
    const body = `process.stdout.write(${JSON.stringify(lines.map((l) => `${l}\n`).join(""))});${sleeper}`;
    const run = await core.start({
      kind: "agent",
      ownerId: "dur-snap",
      command: NODE,
      args: ["-e", body],
      cwd: path.join(dir, "dur-snap_sandbox"),
      extra: { label: "x" },
    });
    const expected = Buffer.byteLength(lines.map((l) => `${l}\n`).join(""));
    expect(expected).toBeGreaterThan(lines.join("\n").length + 1);
    const { readTailState } = await import("./run-durable");
    await until(async () => (await readTailState(dir, run.runId))?.offset === expected);
    const state = await readTailState(dir, run.runId);
    expect(state?.outputFile).toBe(path.join(dir, `${run.runId}.out`));
    expect(state?.logSize).toBe((await fs.stat(run.logFile)).size);
    core.cancel(run.runId);
    await waitForStatus(core, run.runId, "interrupted");
  });

  it("counts a result line's cost exactly once", async () => {
    const core = new RunnerCore(
      dir,
      strategy,
      undefined,
      undefined,
      undefined,
      formatClaudeStreamLine,
    );
    await core.init();
    const line = JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "ok",
      total_cost_usd: 0.25,
    });
    const run = await core.start({
      kind: "agent",
      ownerId: "dur-cost",
      command: NODE,
      args: ["-e", `console.log(${JSON.stringify(line)});console.log("PROGRESS 100")`],
      cwd: path.join(dir, "dur-cost_sandbox"),
      extra: { label: "x" },
    });
    await waitForStatus(core, run.runId, "done");
    expect(core.get(run.runId).costUsd).toBe(0.25);
  });

  it("delete() of a live run removes its .out and .tail.json and stops snapshotting", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const run = await core.start({
      kind: "agent",
      ownerId: "dur-del",
      command: NODE,
      args: ["-e", `console.log("hi");${sleeper}`],
      cwd: path.join(dir, "dur-del_sandbox"),
      extra: { label: "x" },
    });
    const out = path.join(dir, `${run.runId}.out`);
    const tail = path.join(dir, `${run.runId}.tail.json`);
    await until(() => exists(tail));
    await core.delete(run.runId);
    await sleep(1400); // longer than one snapshot interval
    expect(await exists(out)).toBe(false);
    expect(await exists(tail)).toBe(false);
  });

  it("onExit(undefined) settles from the stream's verdict instead of an exit code", async () => {
    const core = new RunnerCore(dir, strategy);
    await core.init();
    const run = await core.start({
      kind: "agent",
      ownerId: "dur-exit",
      command: NODE,
      args: ["-e", `console.log("PROGRESS 100");${sleeper}`],
      cwd: path.join(dir, "dur-exit_sandbox"),
      extra: { label: "x" },
    });
    await until(async () => (await fs.readFile(run.logFile, "utf8")).includes("PROGRESS 100"));
    const handles = (
      core as unknown as {
        runs: Map<string, { onExit?: (c: number | null | undefined) => Promise<void> }>;
      }
    ).runs;
    await handles.get(run.runId)?.onExit?.(undefined);
    expect(core.get(run.runId).status).toBe("done");
    process.kill(-run.pid, "SIGKILL");
  });
});

describe("RunnerCore durable restart (shutdown leaves children alive; boot reattaches)", () => {
  let dir: string;
  const cores: RunnerCore<TestRecord>[] = [];
  const pids: number[] = [];
  const exists = (f: string) =>
    fs.access(f).then(
      () => true,
      () => false,
    );
  async function until(cond: () => Promise<boolean> | boolean, timeoutMs = 8000): Promise<void> {
    const start = Date.now();
    while (!(await cond())) {
      if (Date.now() - start > timeoutMs) throw new Error("until: timed out");
      await sleep(25);
    }
  }
  const sleeper = "setInterval(()=>{},1000)";
  const mk = (...args: ConstructorParameters<typeof RunnerCore<TestRecord>>) => {
    const core = new RunnerCore<TestRecord>(...args);
    cores.push(core);
    return core;
  };
  const resultLine = (cost: number, subtype = "success") =>
    JSON.stringify({
      type: "result",
      subtype,
      is_error: subtype !== "success",
      result: "ok",
      total_cost_usd: cost,
    });
  const spec = (owner: string, body: string[], extra: Record<string, unknown> = {}) => ({
    kind: "agent" as const,
    ownerId: owner,
    command: NODE,
    args: body,
    cwd: path.join(dir, `${owner}_sandbox`),
    extra: { label: "x" },
    ...extra,
  });
  const tailPath = (runId: string) => path.join(dir, `${runId}.tail.json`);
  const readTail = async (runId: string) => JSON.parse(await fs.readFile(tailPath(runId), "utf8"));
  /** Start a run on `core`, wait for its first tail state, then "quit the API". */
  async function startAndQuit(
    core: RunnerCore<TestRecord>,
    s: ReturnType<typeof spec>,
    ready?: (runId: string) => Promise<boolean>,
  ) {
    const run = await core.start(s);
    pids.push(run.pid);
    await until(
      async () => (await exists(tailPath(run.runId))) && (!ready || (await ready(run.runId))),
    );
    await core.shutdown();
    return run;
  }
  const logOf = (logFile: string) => fs.readFile(logFile, "utf8");

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "runner-restart-"));
  });
  afterEach(async () => {
    for (const pid of pids.splice(0)) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* gone */
      }
    }
    await Promise.all(cores.splice(0).map((c) => c.shutdown().catch(() => {})));
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("reattaches a live run: the log has every line exactly once and one done event", async () => {
    const body = `let i=1;const t=setInterval(()=>{console.log("L"+i);if(i++===6){clearInterval(t);console.log("PROGRESS 100")}},100)`;
    const core1 = mk(dir, strategy);
    await core1.init();
    const run = await core1.start(spec("re-dup", ["-e", body]));
    pids.push(run.pid);
    await until(async () => (await logOf(run.logFile)).includes("L3"));
    await core1.shutdown();

    const core2 = mk(dir, strategy);
    const statuses: string[] = [];
    core2.onStatus((r) => {
      if (r.runId === run.runId) statuses.push(r.status);
    });
    await core2.init();
    await waitForStatus(core2, run.runId, "done");
    await sleep(300);
    expect(statuses.filter((s) => s === "done")).toHaveLength(1);
    const lines = (await logOf(run.logFile)).split("\n").filter(Boolean);
    expect(lines.filter((l) => /^L\d$/.test(l))).toEqual(["L1", "L2", "L3", "L4", "L5", "L6"]);
    expect(core2.get(run.runId).exitCode).toBeUndefined();
  });

  it("never double-counts a result line's cost across a restart (fresh or stale snapshot)", async () => {
    for (const stale of [false, true]) {
      const body = `console.log(${JSON.stringify(resultLine(0.5))});setTimeout(()=>process.exit(0),1500)`;
      const core1 = mk(dir, strategy, undefined, undefined, undefined, formatClaudeStreamLine);
      await core1.init();
      const run = await startAndQuit(core1, spec(`re-cost-${stale}`, ["-e", body]), async (id) => {
        return (await fs.readFile(path.join(dir, `${id}.log`), "utf8").catch(() => "")).length > 0;
      });
      if (stale) {
        // A snapshot taken before the result line was handled: offset 0, no cost.
        const t = await readTail(run.runId);
        await fs.writeFile(
          tailPath(run.runId),
          JSON.stringify({
            ...t,
            offset: 0,
            logSize: 0,
            costUsd: undefined,
            completion: "unknown",
          }),
        );
      }
      const core2 = mk(dir, strategy, undefined, undefined, undefined, formatClaudeStreamLine);
      await core2.init();
      await waitForStatus(core2, run.runId, "done");
      expect(core2.get(run.runId).costUsd).toBe(0.5);
    }
  });

  describe("settles from the file when the child finished while the API was down", () => {
    async function settle(
      owner: string,
      body: string,
      mkOpts: { limit?: boolean; engine?: "opencode" } = {},
    ) {
      const mkCore = () =>
        mk(
          dir,
          strategy,
          mkOpts.limit ? () => {} : undefined,
          undefined,
          undefined,
          formatClaudeStreamLine,
        );
      const core1 = mkCore();
      await core1.init();
      const extra =
        mkOpts.engine === "opencode" ? { engine: "opencode" as const, opencodeConfig: "{}" } : {};
      const run = await startAndQuit(core1, spec(owner, ["-e", body], extra));
      await until(() => !isProcAlive(run.pid));
      const core2 = mkCore();
      await core2.init();
      return { run, core2 };
    }
    const sleepThen = (lines: string[], ms = 700) =>
      `${lines.map((l) => `console.log(${JSON.stringify(l)});`).join("")}setTimeout(()=>{},${ms})`;

    it("done on a successful stream result", async () => {
      const { run, core2 } = await settle("st-ok", sleepThen([resultLine(0.1)], 500));
      expect(core2.get(run.runId).status).toBe("done");
      expect(await exists(tailPath(run.runId))).toBe(false);
    });
    it("interrupted when it died without a result", async () => {
      const { run, core2 } = await settle("st-dead", sleepThen(["hello"], 500));
      expect(core2.get(run.runId).status).toBe("interrupted");
      expect(core2.get(run.runId).exitCode).toBeUndefined();
    });
    it("error when the result succeeded but the agent reported ZIBBY_STATUS: blocked", async () => {
      const { run, core2 } = await settle(
        "st-blocked",
        sleepThen(["ZIBBY_STATUS: blocked no permission", resultLine(0.1)], 500),
      );
      expect(core2.get(run.runId).status).toBe("error");
    });
    it("opencode step_finish stop -> done, tool-calls last -> interrupted", async () => {
      const finish = (reason: string) =>
        JSON.stringify({
          type: "step_finish",
          sessionID: "s",
          part: { type: "step-finish", reason },
        });
      const ok = await settle("st-oc-ok", sleepThen([finish("tool-calls"), finish("stop")], 500), {
        engine: "opencode",
      });
      expect(ok.core2.get(ok.run.runId).status).toBe("done");
      const mid = await settle("st-oc-mid", sleepThen([finish("tool-calls")], 500), {
        engine: "opencode",
      });
      expect(mid.core2.get(mid.run.runId).status).toBe("interrupted");
    });
    it("a limit line without a success is interrupted, never paused-limit", async () => {
      const { run, core2 } = await settle(
        "st-limit",
        sleepThen(["Claude usage limit reached | 1780833600"], 500),
        { limit: true },
      );
      expect(core2.get(run.runId).status).toBe("interrupted");
      expect(await exists(path.join(dir, `${run.runId}.pending.json`))).toBe(false);
    });
  });

  it("a reused pid (fingerprint mismatch) is treated as dead: settles from the file, never signalled", async () => {
    const core1 = mk(dir, strategy);
    await core1.init();
    const run = await startAndQuit(core1, spec("re-reuse", ["-e", `console.log("hi");${sleeper}`]));
    const t = await readTail(run.runId);
    await fs.writeFile(
      tailPath(run.runId),
      JSON.stringify({ ...t, pidFingerprint: "not-this-process" }),
    );
    const core2 = mk(dir, strategy);
    await core2.init();
    expect(core2.get(run.runId).status).toBe("interrupted");
    await sleep(300);
    expect(isProcAlive(run.pid)).toBe(true); // not ours: never signalled
  });

  it("an unknown liveness keeps the run running (no settle/kill/emit) until it resolves", async () => {
    const release = path.join(dir, "release-unknown");
    const body = `const fs=require("fs");console.log("hi");setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))process.exit(0)},50)`;
    const core1 = mk(dir, strategy);
    await core1.init();
    const run = await startAndQuit(core1, spec("re-unknown", ["-e", body]));
    let verdict: "unknown" | "alive" | "dead" = "unknown";
    const core2 = mk(dir, strategy, undefined, undefined, undefined, undefined, undefined, {
      liveness: async () => verdict,
      recheckMs: 50,
      livenessMs: 50,
    });
    const emitted: string[] = [];
    core2.onStatus((r) => emitted.push(r.status));
    await core2.init();
    await sleep(800); // ps "failed": nothing is proven
    expect(core2.get(run.runId).status).toBe("running");
    expect(emitted).toEqual([]);
    expect(isProcAlive(run.pid)).toBe(true);
    verdict = "alive";
    await sleep(400);
    expect(core2.get(run.runId).status).toBe("running");
    verdict = "dead"; // the next fingerprint re-check proves it
    // The event follows the sidecar write, so it comes after the in-memory status.
    await until(() => emitted.length > 0);
    expect(core2.get(run.runId).status).toBe("interrupted");
    expect(emitted).toEqual(["interrupted"]);
    expect(isProcAlive(run.pid)).toBe(true); // proven-dead settles; it never signals
  });

  describe("operator teardown of a reattached run re-verifies the pid first", () => {
    async function reattach(owner: string, initial: "unknown" | "alive" | "dead") {
      const core1 = mk(dir, strategy);
      await core1.init();
      const run = await startAndQuit(core1, spec(owner, ["-e", `console.log("hi");${sleeper}`]));
      const state = { verdict: initial };
      const core2 = mk(dir, strategy, undefined, undefined, undefined, undefined, undefined, {
        liveness: async () => state.verdict,
      });
      await core2.init();
      return { run, core2, state };
    }

    it("liveness unknown: cancel signals nothing and the run stays", async () => {
      const { run, core2 } = await reattach("td-unknown", "unknown");
      core2.cancel(run.runId);
      await sleep(500);
      expect(isProcAlive(run.pid)).toBe(true);
      expect(core2.get(run.runId).status).toBe("running");
      await core2.delete(run.runId); // delete must not signal either
      await sleep(300);
      expect(isProcAlive(run.pid)).toBe(true);
    });

    it("liveness alive: cancel signals the group and the run lands interrupted", async () => {
      const { run, core2 } = await reattach("td-alive", "alive");
      core2.cancel(run.runId);
      await waitForStatus(core2, run.runId, "interrupted");
      await until(() => !isProcAlive(run.pid));
    });

    it("liveness dead (pid reused since boot): cancel settles without signalling", async () => {
      const { run, core2, state } = await reattach("td-dead", "alive");
      state.verdict = "dead";
      core2.cancel(run.runId);
      await waitForStatus(core2, run.runId, "interrupted");
      await sleep(300);
      expect(isProcAlive(run.pid)).toBe(true);
    });
  });

  it("a reattached run whose process vanished settles even while liveness stays unknown (ESRCH)", async () => {
    const core1 = mk(dir, strategy);
    await core1.init();
    const run = await startAndQuit(core1, spec("re-esrch", ["-e", `console.log("hi");${sleeper}`]));
    const core2 = mk(dir, strategy, undefined, undefined, undefined, undefined, undefined, {
      liveness: async () => "unknown",
      recheckMs: 50,
    });
    await core2.init();
    expect(core2.get(run.runId).status).toBe("running");
    process.kill(-run.pid, "SIGKILL");
    await waitForStatus(core2, run.runId, "interrupted");
  });

  it("does not re-route an INTENT line replayed from a stale snapshot", async () => {
    const body = `console.log('INTENT {"action":"payment"}');${sleeper}`;
    const core1 = mk(dir, strategy, undefined, () => {});
    await core1.init();
    const run = await startAndQuit(
      core1,
      spec("re-stale-intent", ["-e", body]),
      async (id) => (await readTail(id)).offset > 0,
    );
    const t = await readTail(run.runId);
    await fs.writeFile(tailPath(run.runId), JSON.stringify({ ...t, offset: 0, logSize: 0 }));
    const seen: string[] = [];
    const core2 = mk(dir, strategy, undefined, (id) => {
      seen.push(id);
    });
    await core2.init();
    await sleep(600);
    expect(seen).toEqual([]);
  });

  it("an awaiting-approval run survives shutdown; resume releases it, cancel denies and kills it", async () => {
    for (const mode of ["resume", "cancel"] as const) {
      const onIntent = (c: RunnerCore<TestRecord>) => (runId: string) => {
        void c.holdForApproval(runId);
      };
      const ref: { c?: RunnerCore<TestRecord> } = {};
      const core1 = mk(dir, strategy, undefined, (id) =>
        onIntent(ref.c as RunnerCore<TestRecord>)(id),
      );
      ref.c = core1;
      await core1.init();
      const cwd = path.join(dir, `held-${mode}`);
      const run = await core1.start({
        kind: "agent",
        ownerId: `held-${mode}`,
        command: NODE,
        args: fileIntentScript(cwd),
        cwd,
        extra: { label: "x" },
      });
      pids.push(run.pid);
      await waitForStatus(core1, run.runId, "awaiting-approval", 15000);
      await until(() => exists(tailPath(run.runId)));
      await core1.shutdown();

      const ref2: { c?: RunnerCore<TestRecord> } = {};
      const seen: string[] = [];
      const core2 = mk(dir, strategy, undefined, (id) => {
        seen.push(id);
      });
      ref2.c = core2;
      await core2.init();
      expect(core2.get(run.runId).status).toBe("awaiting-approval");
      expect(isProcAlive(run.pid)).toBe(true);
      await sleep(600); // the watcher is armed but the request was consumed once already
      expect(seen).toEqual([]);
      if (mode === "resume") {
        await core2.resume(run.runId);
        await waitForStatus(core2, run.runId, "done", 15000);
      } else {
        core2.cancel(run.runId);
        await waitForStatus(core2, run.runId, "interrupted");
        await until(() => !isProcAlive(run.pid));
      }
    }
  }, 40000);

  describe("stale gate files", () => {
    it("drops an intent-request whose lock holder is dead without calling onIntent", async () => {
      const seen: string[] = [];
      const core = mk(dir, strategy, undefined, (id) => {
        seen.push(id);
      });
      await core.init();
      const cwd = path.join(dir, "gate-dead");
      const run = await core.start(spec("gate-dead", ["-e", sleeper], { cwd }));
      pids.push(run.pid);
      const gone = (await import("node:child_process")).spawnSync(NODE, ["-e", ""]);
      await fs.writeFile(path.join(cwd, "intent.lock"), String(gone.pid));
      await fs.writeFile(
        path.join(cwd, "intent-request.json"),
        JSON.stringify({ action: "payment", metrics: { "purchase.amount": 1 } }),
      );
      await until(async () => !(await exists(path.join(cwd, "intent-request.json"))));
      await sleep(400);
      expect(seen).toEqual([]);
      expect(await exists(path.join(cwd, "intent.lock"))).toBe(false);
    });

    it("drops an intent-request with no lock at all (the hook is gone)", async () => {
      const seen: string[] = [];
      const core = mk(dir, strategy, undefined, (id) => {
        seen.push(id);
      });
      await core.init();
      const cwd = path.join(dir, "gate-nolock");
      const run = await core.start(spec("gate-nolock", ["-e", sleeper], { cwd }));
      pids.push(run.pid);
      await fs.writeFile(
        path.join(cwd, "intent-request.json"),
        JSON.stringify({ action: "payment" }),
      );
      await until(async () => !(await exists(path.join(cwd, "intent-request.json"))));
      await sleep(400);
      expect(seen).toEqual([]);
    });

    it("routes a live-holder request exactly once", async () => {
      const seen: string[] = [];
      const core = mk(dir, strategy, undefined, (id) => {
        seen.push(id);
      });
      await core.init();
      const cwd = path.join(dir, "gate-live");
      const run = await core.start(spec("gate-live", ["-e", sleeper], { cwd }));
      pids.push(run.pid);
      await fs.writeFile(path.join(cwd, "intent.lock"), String(process.pid));
      await fs.writeFile(
        path.join(cwd, "intent-request.json"),
        JSON.stringify({ action: "payment", metrics: { "purchase.amount": 1 } }),
      );
      await until(() => seen.length > 0);
      await sleep(600);
      expect(seen).toEqual([run.runId]);
    });
  });

  it("a secondary instance mirrors a reattachable run read-only: no tailer, no write, no kill", async () => {
    const core1 = mk(dir, strategy);
    await core1.init();
    const run = await startAndQuit(
      core1,
      spec("re-secondary", ["-e", `console.log("hi");${sleeper}`]),
    );
    const sidecarFile = path.join(dir, `${run.runId}.json`);
    const before = await fs.readFile(sidecarFile, "utf8");
    const tailBefore = await fs.readFile(tailPath(run.runId), "utf8");
    process.env.ZIBBY_ROLE = "secondary";
    initInstanceRole({ port: 0 });
    try {
      const core2 = mk(dir, strategy);
      await core2.init();
      expect(core2.get(run.runId).status).toBe("running");
      const handle = (
        core2 as unknown as { runs: Map<string, { tailer?: unknown; log?: unknown }> }
      ).runs.get(run.runId);
      expect(handle?.tailer).toBeUndefined();
      expect(handle?.log).toBeUndefined();
      process.kill(-run.pid, "SIGKILL"); // died while a secondary watches: it must not settle
      await sleep(1300);
      expect(core2.get(run.runId).status).toBe("running");
      expect(await fs.readFile(sidecarFile, "utf8")).toBe(before);
      expect(await fs.readFile(tailPath(run.runId), "utf8")).toBe(tailBefore);
    } finally {
      delete process.env.ZIBBY_ROLE;
      resetInstanceRoleForTest();
    }
  });

  it("a running sidecar with NO tail state keeps the pgid monitor", async () => {
    const { spawn } = await import("node:child_process");
    const child = spawn(NODE, ["-e", sleeper], { detached: true, stdio: "ignore" });
    child.unref();
    const pid = child.pid as number;
    pids.push(pid);
    const runId = `legacy_1780000000000_${pid}`;
    await fs.writeFile(
      path.join(dir, `${runId}.json`),
      JSON.stringify({
        runId,
        kind: "agent",
        status: "running",
        pct: 5,
        cwd: path.join(dir, "legacy"),
        startedAt: new Date().toISOString(),
        pid,
        pgid: pid,
        logFile: path.join(dir, `${runId}.log`),
      }),
    );
    const core = mk(dir, strategy);
    await core.init();
    expect(core.get(runId).status).toBe("running");
    process.kill(-pid, "SIGKILL");
    await waitForStatus(core, runId, "interrupted");
  });

  it("a limit pause raced by resume() does not lose the respawned run's .out / .tail.json", async () => {
    const marker = path.join(dir, "limit-marker");
    const body = `const fs=require("fs");if(!fs.existsSync(${JSON.stringify(marker)})){fs.writeFileSync(${JSON.stringify(marker)},"1");console.log("Claude usage limit reached | 1780833600");process.exit(1)}console.log("second");${sleeper}`;
    const ref: { c?: RunnerCore<TestRecord> } = {};
    const core = mk(dir, strategy, () => {});
    ref.c = core;
    core.onStatus((r) => {
      if (r.status === "paused-limit") void core.resume(r.runId);
    });
    await core.init();
    const run = await core.start(spec("re-race", ["-e", body]));
    pids.push(run.pid);
    await until(async () => (await logOf(run.logFile)).includes("second"));
    await sleep(500);
    pids.push(core.get(run.runId).pid);
    expect(await exists(path.join(dir, `${run.runId}.out`))).toBe(true);
    await until(() => exists(tailPath(run.runId)));
  });

  it("writes no tail snapshot before the pid fingerprint is resolved", async () => {
    const core = mk(dir, strategy);
    await core.init();
    const run = await core.start(spec("re-fp", ["-e", `console.log("hi");${sleeper}`]));
    pids.push(run.pid);
    const handles = (core as unknown as { runs: Map<string, Record<string, unknown>> }).runs;
    const handle = handles.get(run.runId) as {
      pidFingerprint?: string;
      tailWrites?: Promise<void>;
    };
    await until(() => exists(tailPath(run.runId)));
    await fs.rm(tailPath(run.runId));
    handle.pidFingerprint = undefined;
    (core as unknown as { snapshotTailState(h: unknown): void }).snapshotTailState(handle);
    await handle.tailWrites;
    expect(await exists(tailPath(run.runId))).toBe(false);
  });
});
