/**
 * The manual items a phase left for the operator: the list under a heading such as
 * `## Musíš udělat ty`, `## ✋ Na tobě` or `## Waiting on you` in a phase's `produces`.
 * Agents write these when part of the work cannot be automated; the engine lifts them out
 * so they surface on the next checkpoint, in the run summary and in the briefing instead
 * of staying buried in a stage file.
 */

const TODO_HEADING =
  /^(#{1,6})\s+(?:✋\s*)?(?:musíš udělat ty|na tobě|čeká na tebe|waiting on you)(?![\p{L}\p{N}])/iu;
const HEADING = /^(#{1,6})\s/;
const ITEM = /^\s*[-*]\s+(?!\[[ xX]\]\s)(.*\S)\s*$/;
/** "nic", "- nic", "Nic — všechno proběhlo automaticky." — the agent's way of saying none. */
const NOTHING = /^nic\b/i;
/** Cap per artifact: a runaway list must not flood the briefing. */
const MAX_ITEMS = 50;

/** Top-level list items of every operator-todo section of one markdown file, in order. */
export function extractOperatorTodos(markdown: string): string[] {
  const items: string[] = [];
  let level = 0; // >0 while inside a todo section: the section heading's level
  let open = false; // the last item line was kept, so an indented line continues it
  for (const line of markdown.split(/\r?\n/)) {
    const todo = TODO_HEADING.exec(line);
    const heading = todo ?? HEADING.exec(line);
    if (heading) {
      if (todo) level = todo[1]!.length;
      else if (level && heading[1]!.length <= level) level = 0;
      open = false;
      continue;
    }
    if (!level) continue;
    // An indented line (wrapped text or a nested bullet) belongs to the item above it.
    if (/^\s{2,}\S/.test(line)) {
      if (open) items[items.length - 1] += ` ${line.trim().replace(/^[-*]\s+/, "")}`;
      continue;
    }
    const text = ITEM.exec(line)?.[1]
      ?.replace(/^\*\*(.*)\*\*$/, "$1")
      .trim();
    open = Boolean(text && !NOTHING.test(text) && items.length < MAX_ITEMS);
    if (open) items.push(text!);
  }
  return items;
}
