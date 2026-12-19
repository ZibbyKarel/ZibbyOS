import { UnauthorizedException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import type { OperatorTokenService } from "../approvals/operator-token.service";
import { fakeSystemConfigStore } from "./system-config.fixture";
import { SystemController } from "./system.controller";

describe("SystemController.putConfig (operator-only engine switch)", () => {
  const op = { "x-zibby-operator-token": "tok" };
  const make = () => {
    const store = fakeSystemConfigStore();
    const tokens = { token: () => "tok" } as unknown as OperatorTokenService;
    return { store, c: new SystemController(store, tokens) };
  };

  it("401s an engine or model change without the operator token", async () => {
    const { store, c } = make();
    const cur = store.current();
    await expect(
      c.putConfig({ ...cur, opencodeModel: "opencode/other" }, {}),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      c.putConfig(
        { ...cur, opencodeModel: "opencode/big-pickle" },
        { "x-zibby-operator-token": "bad" },
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(store.current().aiEngine).toBe(cur.aiEngine);
  });

  it("never changes aiEngine / pendingAiEngine through the generic PUT (stale spread)", async () => {
    const { store, c } = make();
    await store.write({ ...store.current(), aiEngine: "opencode", pendingAiEngine: "claude" });
    const stale = {
      ...store.current(),
      aiEngine: "claude" as const,
      pendingAiEngine: undefined,
      dockDoneTasksLimit: 30,
    };
    await c.putConfig(stale, {});
    expect(store.current().aiEngine).toBe("opencode");
    expect(store.current().pendingAiEngine).toBe("claude");
    expect(store.current().dockDoneTasksLimit).toBe(30);
  });

  it("401s a model-family change without the token (A31)", async () => {
    const { store, c } = make();
    const cur = store.current();
    await expect(c.putConfig({ ...cur, modelFamily: "openai" }, {})).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await c.putConfig({ ...cur, modelFamily: "openai" }, op);
    expect(store.current().modelFamily).toBe("openai");
  });

  it("401s a tier-mapping change without the token (A20), not a no-op resave", async () => {
    const { store, c } = make();
    const cur = store.current();
    const tiers = { opus: "opencode/big-pickle" };
    await expect(c.putConfig({ ...cur, opencodeTierModels: tiers }, {})).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await c.putConfig({ ...cur, opencodeTierModels: tiers }, op);
    await expect(
      c.putConfig({ ...store.current(), maxConcurrentRuns: 2 }, {}),
    ).resolves.toMatchObject({ opencodeTierModels: tiers });
  });

  it("401s switching the clipboard watch without the token, in either direction", async () => {
    const { store, c } = make();
    const cur = store.current();
    expect(cur.downloadClipboardWatch).toBe(false);
    await expect(c.putConfig({ ...cur, downloadClipboardWatch: true }, {})).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(store.current().downloadClipboardWatch).toBe(false);
    await c.putConfig({ ...cur, downloadClipboardWatch: true }, op);
    expect(store.current().downloadClipboardWatch).toBe(true);
    await expect(
      c.putConfig({ ...store.current(), downloadClipboardWatch: false }, {}),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    // Saving other settings with the watch unchanged needs no token.
    await expect(
      c.putConfig({ ...store.current(), maxConcurrentRuns: 2 }, {}),
    ).resolves.toMatchObject({ downloadClipboardWatch: true });
  });

  it("ignores an engine change (even with the token) and saves any other change without it", async () => {
    const { store, c } = make();
    const cur = store.current();
    await expect(c.putConfig({ ...cur, aiEngine: "claude" }, op)).resolves.toMatchObject({
      aiEngine: cur.aiEngine,
    });
    await expect(
      c.putConfig({ ...store.current(), maxConcurrentRuns: 3 }, {}),
    ).resolves.toMatchObject({ maxConcurrentRuns: 3 });
  });
});
