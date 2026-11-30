# TODO 44 — Chat: file cards and internal pages in the right panel

Raw item (operator, Czech):

> Chat by měl umět v případě že chci vytvořit soubor, zobrazit soubor mi zobrazit ikonku souboru v
> rámci chatu a stejně jako při kliku na běh bych ho měl být schopen otevřít v pravém panelu -
> obrázky, textové soubory, markdowny, html,... co jde otevřít tak otevřít v pravém panelu. Měl bych
> tam být schopný otevírat i webové odkazy případně i linky do ZibbyOS samotného v případě kdy se
> zeptám třeba "ukaž mi mozek", "ukaž mi levely autonomie",.... Design máme responzivní tak by se to
> nemuselo zobrazovat špatně

## Meaning

1. **File card.** When the operator asks Zibby to create or show a file, the chat shows a file card
   (icon + name + path). Clicking it opens the file in the chat's right side panel (same slot as run
   detail / canvas / web), split or full, like the run card does today.
2. **File viewer panel** renders by type: images inline, Markdown rendered, plain text / code as a
   code block, HTML in a sandboxed frame. Anything else: name, size and an "open" link.
3. **Web links** already work (`open_url` → `web` card → Electron WebContentsView panel). Keep as is;
   only make sure the persona tells the model to use it for "ukaž mi <url>".
4. **Internal ZibbyOS pages.** "ukaž mi mozek" / "ukaž mi levely autonomie" → a page card that opens
   that ZibbyOS route inside the right panel. The app is responsive, so the page renders at panel
   width.

## Current state (main, 2026-11-30)

- Widgets: `libs/contracts/src/chat/chat.schema.ts` `ChatWidgetSchema` (discriminated union on `kind`;
  `web` = `{url, title?}`, `canvas`, `run`, `approval`, list kinds). No `file`/`page` kind.
- Server tools: `apps/api/src/chat/chat-mcp.controller.ts` (`open_url` L495 pushes `web` via
  `this.toolResults.pushWidget`); raw tool_use for widget-pushing tools is skipped in
  `chat-session.service.ts` ~L983-990 (list must include the new tools). Persona:
  `apps/api/src/chat/chat-persona.ts` L83-100.
- Web: `apps/web/features/zibby/widgets/ChatWidgetCard.tsx` exhaustive switch; side-panel state in
  `apps/web/features/chat/ChatContext.tsx` (slices `canvas`, `web`, `detail`; each `open*` nulls the
  others; conversation-scoped). Slot rendered in `apps/web/features/zibby/ZibbyHost.tsx` ~L505-531
  (`side` of DS `ZibbyOverlay`); no side slot on phone (`useIsPhone`).
- Files: only `GET /api/notes/file` (vault `.md`, JSON) and `GET /api/tasks/attachments/:setId/:name`
  (bytes). No general file-bytes endpoint. DS has `FilePreview` (row + `iconForFile`), `Markdown`,
  `CodeBlock`.
- Real routes: Mozek = `/knowledge/brain`, autonomy levels = `/governance/autonomy`.
  `zibbyHrefToPath` (`features/canvas/canvasActions.ts`) has stale segments (`/memory`, `/gates`) —
  not touched here except where reused.

## Rulings

- **Where files come from.** Chat turns run with cwd = the tagged project's path (else the API's
  cwd) and can write via the gated `Bash` tool (Write/Edit are hidden); runs write into project
  worktrees and the vault. So a chat-shown file can live anywhere — a root allowlist would reject
  the headline case. Instead **only files explicitly registered by `show_file` are servable.**
- **Contract-first.** Two new widget kinds in `ChatWidgetSchema`:
  - `file`: `{ fileId: string, path: string (absolute, display only), title?: string }`
  - `page`: `{ path: string (internal app path: starts with "/", not "//", no scheme, no "\"), title?: string }`
- **Server tools** (chat MCP): `show_file {path, title?}` and `open_page {path, title?}`, both
  push their widget like `open_url`. `show_file` registers the file (below) and pushes
  `{kind:"file", fileId, path, title}`; a rejected path returns a text error to the model and
  pushes nothing. Add both to the skipped raw tool_use list and to the persona (after creating or
  writing a file → `show_file`; "ukaž mi <stránku ZibbyOS>" → `open_page` with the real route; list
  the main routes incl. `/knowledge/brain`, `/governance/autonomy`).
- **File registry** (`apps/api/src/files/`): `register(path)` resolves `realpath`, and rejects
  unless it is an existing regular file, absolute, under the operator's home dir, with **no path
  segment starting with "."** (dotfiles/.env/.ssh/.git), not inside the ZibbyOS data dir /
  gate-protected dirs (reuse the chat gate's `protectedDirs` logic — export it), and not matching
  secret-ish names (`*.pem`, `*.key`, `*.p12`, `id_*`, `*credential*`, `*secret*`, `*token*`).
  `fileId` = first 16 hex chars of sha256(realpath) (idempotent). Persisted as a JSON map
  `{fileId: path}` in the data dir (`chat-files.json`, atomic write via the existing file utils) so
  cards survive an API restart.
- **File bytes endpoint**: contract route `GET /api/files/:fileId` (new resource `files`), raw
  bytes via `StreamableFile` (like `tasks.controller` attachments), content type from the
  extension, `inline` disposition, and `Content-Security-Policy: sandbox` on every response so
  served HTML/SVG can never run with the API origin's privileges. Unknown id → 404; file gone →
  404; re-checks the same denials at read time (file may have been swapped for a symlink).
  The viewer shows at most the first 1 MB of text.
- **Side panel**: new `file` slice and `page` slice in `ChatContext` (same pattern as `web`:
  conversation-scoped, opening one nulls the others, resets mode to split).
  - `ZibbyFilePanel`: header (name, path, open-raw link, expand, close) and body by extension:
    image (`png jpg jpeg gif webp svg avif`) → `<img>` from the raw URL; `md/markdown` → DS
    `Markdown`; `html/htm` → `<iframe sandbox="" src=rawUrl>` (no scripts); text/code
    (`txt json yaml yml ts tsx js mjs css csv log py sh toml xml`, and anything with a `text/*`
    response) → DS `CodeBlock`; else → DS `FilePreview` with `href` to the raw URL.
  - `ZibbyPagePanel`: same-origin `<iframe src="<path>">`. Embedding is detected **client-side**
    (`window.self !== window.top`, in a tiny `useIsEmbedded` hook) — not a `?embed=1` query param,
    because App Router layouts don't get `searchParams` and the param is lost on the first
    in-frame navigation. When embedded, `AppShell` (`apps/web/components/layout/AppShell/`,
    mounted by `app/(company)/layout.tsx`) renders only the page content: no nav, top bar, Zibby
    overlay/voice/new-task providers (no nested chat), and `BootSplash` is skipped. No
    `X-Frame-Options`/`frame-ancestors` is set today (checked `next.config`, `apps/api/src/main.ts`,
    `apps/desktop/src`), so same-origin framing works. Header has open-in-app (router.push to the
    frame's current path + close the panel), expand, close.
- **Cards**: `FileWidgetCard` (DS `FilePreview`-style icon + name, click → `chat.openFile`) and
  `PageWidgetCard` (title or path, click → `chat.openPage`). Phone / no chat provider fallback:
  file → open raw URL in a new tab; page → normal link navigation.
- **No new DS primitives** unless a needed one is missing; compose from `FilePreview`, `Markdown`,
  `CodeBlock`, `Container`, `Stack`, `IconButton`. No inline `style` in apps/web.
- i18n: new strings in both `cs.json` and `en.json`.
- Out of scope: editing files in the panel, PDF/video viewers, fixing `zibbyHrefToPath`'s stale
  segments, Electron-specific file handling.
