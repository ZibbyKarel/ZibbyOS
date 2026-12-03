import { describe, expect, it } from "vitest";
import { applyCheckpointTasks, parseCheckpointTasks } from "./checkpointTasks";

const doc = "# Plan\n- [x] one\n  * [ ] two\ntext [x] not a task\n- [X] three";

describe("checkpointTasks", () => {
  it("parses task lines only", () => {
    expect(parseCheckpointTasks(doc)).toEqual([
      { text: "one", checked: true },
      { text: "two", checked: false },
      { text: "three", checked: true },
    ]);
  });

  it("applies states, touching only the marks", () => {
    expect(applyCheckpointTasks(doc, [false, true, true])).toBe(
      "# Plan\n- [ ] one\n  * [x] two\ntext [x] not a task\n- [x] three",
    );
  });
});
