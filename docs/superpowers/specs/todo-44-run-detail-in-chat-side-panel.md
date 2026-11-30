# TODO 44 — chat side panel shows nothing for run details (and web pages)

## TODO item (verbatim)

> Nefunguje zobrazování detailů běhů v rámci pravého panelu v chat overlay. Resp chat se posune,
> panel se otevře ale nic v něm nevidím. měl bych vidět detail běhu tak jak ho vidím když kliknu na
> kartu běhu ve widgetu běhy

Operator follow-up (2026-11-30): the same is broken for web pages; text files show but should fill
the whole height; markdown looks fine.

## Root cause

The chat overlay's side slot is sized like the artifact canvas (`CanvasPanel` is
`flex size-full flex-col`, so it fills the slot). The four other side panels —
`ZibbyDetailPanel`, `ZibbyWebPanel`, `ZibbyFilePanel`, `ZibbyPagePanel`
(`apps/web/features/zibby/`) — use `Container height="100%"` (a block box) around a
`Stack direction="col"`. `Stack` has no height, so it is only as tall as its in-flow content,
and its `Container grow minHeight="0"` body gets no height at all:

- the run/issue/PR detail sheet is `AnchoredSheet` in `panel` presentation = `absolute inset-0`
  → a 0-height box → "panel opens, nothing in it";
- iframes (`web`, `page`, html `file`) with `height="100%"` of an indefinite box fall back to
  150 px / collapse;
- markdown and text are in-flow content, so they show (text capped by `CodeBlock maxHeight="viewport"` = 55vh).

## Requirements

1. The panel body fills the side slot's full height in all four panels, so the run detail sheet
   (and every other Bridge sheet), web pages, app pages and html files are visible.
2. A text file's code block fills the panel height (no 55vh cap); the body scrolls.
3. Markdown and images keep rendering as today (body scrolls).
4. Fix it once in the shared primitive, not per caller with inline styles
   (`react/forbid-dom-props`): add a DS `Stack` prop `fill` (`height: 100%`) and a `CodeBlock`
   `maxHeight="none"` option.
