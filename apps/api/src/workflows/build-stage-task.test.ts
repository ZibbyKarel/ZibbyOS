import { describe, expect, it } from "vitest";
import { buildStageTask, reviewPacksRider } from "./build-stage-task";

describe("buildStageTask", () => {
  it("includes consume/produce lines and no verdict instruction on a non-qualify phase", () => {
    const task = buildStageTask({
      phaseId: "koder",
      consumesAbs: "/run/koder/plan.md",
      producesAbs: "/run/koder/impl.md",
    });
    expect(task).toContain('Proveď fázi workflow "koder".');
    expect(task).toContain('Vstup (pokud existuje) najdeš v "/run/koder/plan.md"');
    // P1-T2: the input is now a read-only reference (a symlink), not a working copy.
    expect(task).toContain("READ-ONLY odkaz");
    expect(task).toContain("ne o pracovní kopii");
    expect(task).toContain('Výstup zapiš do "/run/koder/impl.md".');
    expect(task).not.toContain("<verdict>");
  });

  it("uses the full summary instruction for the final phase, else the short built-in line", () => {
    const base = {
      phaseId: "z",
      consumesAbs: null,
      producesAbs: null,
      summaryAbs: "/r/run-summary.md",
    };
    expect(buildStageTask({ ...base, summaryInstruction: "FULL SKILL TEXT" })).toContain(
      "FULL SKILL TEXT",
    );
    expect(buildStageTask(base)).toContain('"/r/run-summary.md"');
  });

  it("omits the consume/produce lines when those paths are absent", () => {
    const task = buildStageTask({ phaseId: "x", consumesAbs: null, producesAbs: null });
    expect(task).toBe('Proveď fázi workflow "x".');
  });

  it("names the run's input as this run's task when inputAbs is given", () => {
    const task = buildStageTask({
      phaseId: "review",
      consumesAbs: null,
      producesAbs: null,
      inputAbs: "/r/context/input.md",
    });
    expect(task).toContain('Zadání tohoto běhu je v "/r/context/input.md" (READ-ONLY)');
    // In a sub-run input.md is the parent's handoff, so the wording must not claim it is the request.
    expect(task).not.toContain("Původní");
  });

  it("adds all three verdict tokens and the anti-rationalization clause on a qualify phase", () => {
    const task = buildStageTask({
      phaseId: "review",
      consumesAbs: "/run/review/impl.md",
      producesAbs: "/run/review/review.md",
      qualify: true,
    });
    expect(task).toContain("<verdict>pass</verdict>");
    expect(task).toContain("<verdict>gap</verdict>");
    expect(task).toContain("<verdict>drift</verdict>");
    expect(task).toContain("nejsou pass");
    expect(task).toContain("Bez tagu");
  });
  it("spells out the run folder when given", () => {
    const task = buildStageTask({
      phaseId: "x",
      consumesAbs: null,
      producesAbs: null,
      runDirAbs: "/runs/r1",
    });
    expect(task).toContain('($ZIBBY_RUN_DIR) je "/runs/r1"');
  });

  it("names the web project's base URL when given (TODO 13)", () => {
    const task = buildStageTask({
      phaseId: "explore",
      consumesAbs: null,
      producesAbs: "/run/explore/qa-findings.md",
      webUrl: "https://shop.example.com",
    });
    expect(task).toContain('Testovaný web (base URL): "https://shop.example.com"');
  });

  it("adds no web line without a webUrl", () => {
    expect(buildStageTask({ phaseId: "x", consumesAbs: null, producesAbs: null })).not.toContain(
      "Testovaný web",
    );
  });
});

describe("buildStageTask prompt + skill", () => {
  it("appends the step prompt and then the skill section", () => {
    const task = buildStageTask({
      phaseId: "x",
      consumesAbs: null,
      producesAbs: null,
      prompt: "Zkontroluj bezpečnost.",
      skills: [{ name: "security-audit", body: "Audit body" }],
    });
    const p = task.indexOf("## Zadání kroku\nZkontroluj bezpečnost.");
    const s = task.indexOf("## Skill /security-audit\nAudit body");
    expect(p).toBeGreaterThan(task.indexOf('Proveď fázi workflow "x".'));
    expect(s).toBeGreaterThan(p);
  });
});

describe("buildStageTask review packs", () => {
  it("adds the review-packs section after the base block and before the step prompt", () => {
    const task = buildStageTask({
      phaseId: "review",
      consumesAbs: null,
      producesAbs: "/run/review/review.md",
      prompt: "Review it.",
      reviewPacksDirAbs: "/run/review/review-rules",
    });
    const r = task.indexOf("## Review rule packs");
    expect(r).toBeGreaterThan(task.indexOf('Výstup zapiš do "/run/review/review.md".'));
    expect(task.indexOf("## Zadání kroku")).toBeGreaterThan(r);
    expect(task).toContain(reviewPacksRider("/run/review/review-rules"));
    expect(task).toContain('1. Read "/run/review/review-rules/INDEX.md".');
    expect(task).toContain("`Rule packs read: <lanes>`");
    // The id rides the description: a tag inside the severity label would break the
    // `Important:` / `(Important)` finding parsers downstream.
    expect(task).toContain("`[TEST-01] …`");
    expect(task).not.toMatch(/(Critical|Important|Minor) \[/);
  });

  it("has no review-packs section without reviewPacksDirAbs", () => {
    const task = buildStageTask({ phaseId: "x", consumesAbs: null, producesAbs: null });
    expect(task).not.toContain("Review rule packs");
  });
});

describe("buildStageTask — active work (#19)", () => {
  const opts = { phaseId: "build", consumesAbs: null, producesAbs: null };

  it("names the overview file and warns only on overlap", () => {
    const quiet = buildStageTask({
      ...opts,
      activeWork: { abs: "/run/01/active-work.md", overlap: false },
    });
    expect(quiet).toContain('"/run/01/active-work.md"');
    expect(quiet).not.toContain("POZOR");
    const loud = buildStageTask({
      ...opts,
      activeWork: { abs: "/run/01/active-work.md", overlap: true },
    });
    expect(loud).toContain("POZOR: některé soubory mění i jiný běh.");
    expect(buildStageTask(opts)).not.toContain("active-work.md");
  });
});
