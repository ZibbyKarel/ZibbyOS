import type { StateTone } from "@zibby/design-system";
import { describe, expect, it } from "vitest";
import { orbStateTone } from "./orbTone";
import type { ZibbyOrbState } from "./orbState";

describe("orbStateTone", () => {
  const cases: [ZibbyOrbState, boolean, StateTone][] = [
    ["work", false, "working"],
    ["think", false, "thinking"],
    ["search", false, "thinking"],
    ["listen", true, "thinking"],
    ["listen", false, "idle"],
    ["needs", false, "blocked"],
    ["error", false, "error"],
    ["done", false, "done"],
    ["speak", false, "thinking"],
    ["paused", false, "idle"],
    ["ready", false, "idle"],
    ["sleep", false, "idle"],
    ["wake", false, "idle"],
  ];
  it.each(cases)("%s (mic %s) -> %s", (state, micLive, tone) => {
    expect(orbStateTone(state, micLive)).toBe(tone);
  });
});
