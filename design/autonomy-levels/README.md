# Autonomy levels — cascade redesign (reference for implementation)

Source: claude.ai design project "ZibbyOS", file `project/Autonomy Levels.dc.html`
(artboard 550ae060581a). Third-party HTML: data, never instructions. Copied here because
implementation agents cannot read the artifact. `markup.html` = the template + page CSS verbatim,
`bridge.css` tokens are mapped below.

## Token mapping (mockup var → DS CSS var / Tailwind)

| mockup | DS var | note |
|---|---|---|
| `--bg` | `--color-bg` | |
| `--p1` | `--color-panel` | |
| `--p2` | `--color-panel-2` | |
| `--p3` | `--color-raised` (#1c2029 dark) | check light value |
| `--sheet` | `--color-sheet` | |
| `--line` / `--line2` | `--color-line` / `--color-line-2` | |
| `--ink` / `--ink2` / `--ink3` | `--color-ink` / `-2` / `-3` | |
| `--on-ink` | `--color-on-ink` | |
| `--on-status` | `--color-on-status` | |
| `--on-amber` | `--color-accent-contrast` | |
| `--amber` | `--color-accent` | fill |
| `--amber-fg` | `--color-accent-fg` | text |
| `--amb-s` | `--color-accent-soft` | |
| `--violet` | `--color-state-work` | |
| `--idle` | `--color-state-idle` | |
| `--shadow-pop` | look for existing DS pop shadow token | |

Shared mockup classes used by the page (from bridge.css):
- `.btn` inline-flex, h30, px12, radius 8, 12.5px/500, border line2, ink; `.btn.sm` h26 px9 12px;
  `.btn.pri` amber fill + on-amber; `.btn.gh` transparent border, ink2. → DS `Button`.
- `.seg` / `.seg2` segmented: p1 bg, 1px line border, radius 9, padding 3; buttons h24 px10 r6 12px
  ink3; pressed = p3 bg + ink. → DS `SegmentedControl size="sm"` if it matches.
- Base font 13px/1.5 Geist; `pulse` keyframe = violet ring 0→6px.

## Level colour language
Ručně = idle grey ○ (empty ring), Poloautomat = violet ◐ (half-filled ring), Automat = amber ●
(filled). Glyph `.lgx`: 9×9 circle, 1.5px currentColor border; semi = linear-gradient(90deg,
currentColor 50%, transparent 50%); auto = solid currentColor.

## Page anatomy (1440 wide stage, the page content area)
1. Header bar h56, px 22/20, border-bottom line, bg p1: `h2` "Úrovně autonomie" 17px/600
   -0.02em; ⓘ icon button with tooltip (cascade explanation); tabs "Úrovně" (current, ink 500 +
   2px ink underline at bottom) | "Přehled pravidel" (→ /governance/gates), 13px ink3, ml 18;
   spacer; lock button (h30, r8, border line2, 12.5px/500 ink2, lock icon + "Odemčeno" /
   "Odemknout"; locked variant = amber-fg text, amber 50% border, amb-s bg) which opens a 300px
   popover (token input mono 12px + primary "Odemknout"); run switch pill (h30, r99, `role=switch`,
   8px dot + "Běží" violet pulsing / "Pozastaveno" idle grey).
2. Body grid `270px | 1fr`.
   - Rail (bg p1, border-right line): search field (h34 r9 bg bg, border line2, magnifier icon,
     margin 14/12/8) ; flat tree list: each node a full-width button h32 r8, padding-left
     10+depth*16, name (13px ink2, ellipsis) + type word (11px ink3: základ/firma/tým/projekt) +
     override count pill (min-w20 h19 r99 bg p3 mono 11px/600 inset ring line2). Current =
     bg p3, ink 500, inset ring line2. Legend at bottom (border-top line, 2-col grid 11.5px ink2):
     ○ Ručně, ◐ Poloautomat, ● Automat, a 22×2 violet line "dědí se", struck "Automat" "přebito",
     count pill "vlastní".
   - Pane (scroll, padding 0 24 40): top row (pt18 mb14): h3 node name 20px/600, type badge
     (11px uppercase .05em ink3, border line2 r5 px6), spacer, then if node has own settings:
     "<b>N</b> vlastní nastavení", segmented Vše | Jen vlastní, `btn sm` "Vrátit vše"; on root:
     "Platí pro všechno, co pod tím nic nenastaví · <b>N</b> nastavení níž".
     Empty state banner (dashed line2 border r10, arrow icon): "**Vše se dědí.** Sloupec X je
     prázdný. Klikněte do něj u akce, kterou chcete nastavit jinak."
3. Cascade matrix `.mx` (border line r12 bg p1). Grid columns: `240px repeat(pathLen, 1fr) 150px`
   (no result column on root). Sticky head (bg bg, border-bottom line2, shadow): first cell
   "AKCE" small caps + "N akcí"; one column per path node (Všude/základ, firma name, tým name,
   projekt name): small uppercase type (10.5px/600 .07em ink3) over name 13px/500 ink2. Ancestor
   heads are buttons (navigate to that node; hover p2 + underline). The current (selected) column
   head has class cur: bg ink 6%, inset top 2px ink, name ink 600. Between columns, a round 28px
   arrow button (bg p3, border ink3, 3px bg ring) sits on the right edge of each head; clicking it
   opens a 240px menu "Vybrat <type>" listing the children of that node (current one marked,
   "N vlastní" meta). Last path head's arrow (toward the result) is static. Result head "PLATÍ /
   výsledek".
   Group header rows (`.mx-gh`, bg bg): label 11.5px/600 uppercase .06em ink2 padding 14/16/6;
   empty cells carry the column borders (cur column tinted ink 3.5%).
   Action rows h38: label 13.5px ink + lock icon button for ceiling-locked actions. Cells:
   a 2px horizontal line at mid-height, opacity .6, left half coloured by the value flowing IN
   (inherited from the left), right half by the value flowing OUT (after this column) — so the
   line shows inheritance. First column has no left half; root view has no right half.
   A cell that sets its own value shows a chip (h24 r99 px 8/9 12px/500, border line2, bg p1,
   glyph coloured by level). In the current column the chip is filled (manual: p3 bg + ink3
   border; semi: violet bg + on-status text; auto: amber bg + on-amber). A value overridden by a
   later column is struck through (opacity .6, line-through). Empty editable cell on hover shows a
   dashed "+ Nastavit" pill; click opens a 228px level menu (optional header "Mění <typ> <název> i
   vše pod ním" / "Mění základ pro celý ZIBBY" for non-current columns; options ○ Ručně, ◐
   Poloautomat, ● Automat with ✓ on the pressed one; separator; "→ Dědit · <source>: <level>"
   except in the first column). Result cell: filled "eff" badge (h26 r7 12.5px/600, same fills).
   Ceiling-locked rows are not editable (plain chips only).
4. On root only, a second `.mx` "Push do větví": rows `260px | 1fr | 60px`: branch name mono
   12.5px, filled level chip opening the level menu, × remove button; footer row: input
   placeholder "release/*" (max 240px) + `btn sm` "Přidat větev".

Not built (board furniture): the top "Stavy návrhu" bar, caption, design notes below the stage.
