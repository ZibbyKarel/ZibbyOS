/** One GFM task-list line of a checkpoint document (`- [ ] text` / `* [x] text`). */
export interface CheckpointTask {
  text: string;
  checked: boolean;
}

const TASK_LINE = /^(\s*[-*] )\[( |x|X)\] (.+)$/;

/** The task-list items of `markdown`, in document order. */
export function parseCheckpointTasks(markdown: string): CheckpointTask[] {
  return markdown.split("\n").flatMap((line) => {
    const m = TASK_LINE.exec(line);
    return m ? [{ text: m[3] ?? "", checked: m[2] !== " " }] : [];
  });
}

/** `markdown` with only the `[ ]`/`[x]` marks of its task lines set to `states` (by item order). */
export function applyCheckpointTasks(markdown: string, states: boolean[]): string {
  let i = 0;
  return markdown
    .split("\n")
    .map((line) => {
      const m = TASK_LINE.exec(line);
      return m ? `${m[1]}[${states[i++] ? "x" : " "}] ${m[3]}` : line;
    })
    .join("\n");
}
