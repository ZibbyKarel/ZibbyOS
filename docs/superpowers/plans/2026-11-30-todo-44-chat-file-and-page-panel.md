# Chat file cards and internal pages in the side panel — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Zibby chat can show a file as a card that opens a typed viewer in the right side panel, and can open an internal ZibbyOS page (e.g. Mozek, autonomy levels) in that panel.

**Architecture:** Two new chat widget kinds (`file`, `page`) in the contracts. The API gets a small `files` module: a persisted registry that only serves files the chat explicitly registered through a new `show_file` MCP tool, plus a raw byte endpoint. The web gets two new side-panel slices in `ChatContext`, two cards, a file viewer panel, a page panel (same-origin iframe), and an "embedded" mode of `AppShell` that drops the chrome when the app runs inside a frame.

**Tech Stack:** NestJS + ts-rest, Zod (`@zibby/contracts`), Next.js 15 / React 19, next-intl, `@zibby/design-system`, vitest.

**Spec:** `docs/superpowers/specs/todo-44-chat-file-and-page-panel.md`

## Global Constraints

- Work in worktree `/Users/zibar/Workspace/ZibbyOS/worktrees/todo-44-chat-file-and-page-panel`, branch `todo-44-chat-file-and-page-panel`. Never touch `worktrees/*` siblings or the main checkout.
- pnpm only. Prefix shell commands with `rtk`.
- Commit with `PATH="$PWD/node_modules/.bin:$PATH" rtk git commit …` (a global TS 7 shadows the pinned 5.9.3). Never `--no-verify`.
- Pre-commit may block on self-knowledge drift: run `pnpm self-knowledge:generate` and retry the same commit (the note lives in the vault, outside the repo; if the generator writes a tracked file, `git add` exactly that file). Do not run `graphify update .` by hand.
- After each edited file: `pnpm exec prettier --write <file>` and `pnpm exec eslint --fix <file>`; run only the related test file. Web component tests: `pnpm exec vitest run <path> --project web-components`. API: `--project api`. Contracts: `--project contracts` (check `vitest.workspace.ts` for the exact project names if one doesn't match). Typecheck web alone with `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` (apps/api has a pre-existing unrelated tsc error in `machine.service.ts`; check only for NEW errors there with `pnpm exec tsc -p apps/api/tsconfig.json --noEmit`).
- No `any`, no `forwardRef`, no inline `style={{}}` on DOM nodes in apps/web (use DS props; a genuinely needed raw attribute goes behind `// eslint-disable-next-line react/forbid-dom-props`). DS components/cards export a `<Component>TestId` enum; tests select by `getByTestId`.
- New UI strings go into both `apps/web/i18n/messages/cs.json` and `en.json` (flat keys under the existing `zibby.*` namespaces).
- Widget kinds `file`/`page` are emitted only by their tools, never by `show_widget` (same as `web`).
- Allowed image extensions: `png jpg jpeg gif webp svg avif`. Markdown: `md markdown`. HTML: `html htm`. Text/code: `txt json yaml yml ts tsx js mjs css csv log py sh toml xml`. Text viewer shows at most the first 1 MB (1_048_576 bytes).
- Real routes: Mozek = `/knowledge/brain`, autonomy levels = `/governance/autonomy`.

## Review Focus

- A `show_file` call on a secret-ish path (`~/.ssh/id_rsa`, `<repo>/.env`, `~/x/aws-credentials.json`, a file inside the ZibbyOS data dir) must be rejected — test in Task 2.
- A registered file later replaced by a symlink to a secret must not be served — read-time re-check, test in Task 2.
- A `page` path like `//evil.com`, `https://x`, `/\evil.com`, `javascript:` must fail schema validation — test in Task 1.
- An HTML file must render without running scripts (sandboxed iframe + `CSP: sandbox` header) — tests in Tasks 2 and 6.
- Clicking inside the embedded page must not mount a second Zibby overlay / nav (embedded detection survives in-frame navigation) — test in Task 7.

---

### Task 1: Contracts — `file` and `page` widget kinds

**Files:**

- Modify: `libs/contracts/src/chat/chat.schema.ts` (near `HttpUrlSchema` ~L96 and `ChatWidgetSchema` ~L127-186)
- Test: `libs/contracts/src/chat/chat.schema.test.ts`

**Interfaces:**

- Produces:
  - `ChatFileIdSchema = z.string().regex(/^[0-9a-f]{16}$/)`; `type ChatFileId`.
  - `InternalPathSchema = z.string().max(512).regex(/^\/(?![\/\\])[^\\\s]*$/)` — starts with `/`, not `//` or `/\`, no backslash, no whitespace.
  - `ChatWidgetSchema` variants `{ kind: "file", fileId: ChatFileIdSchema, path: z.string().min(1).max(1024), title? }` and `{ kind: "page", path: InternalPathSchema, title? }` (`title` via `...widgetBase`). Doc comments: "Emitted only by `show_file` / `open_page`, never `show_widget`."
  - Do NOT add them to `CHAT_WIDGET_KINDS` (that list is the `show_widget` vocabulary).

- [ ] **Step 1: Failing tests** in `chat.schema.test.ts`, `describe("file / page widgets")`:
  - `file` with `fileId: "0123456789abcdef", path: "/Users/x/a.md"` parses; `fileId: "XYZ"` fails.
  - `page` with `/knowledge/brain` and `/governance/autonomy?x=1` parses; each of `//evil.com`, `/\\evil.com`, `https://x.com`, `javascript:alert(1)`, `knowledge/brain`, `/a b` fails.
- [ ] **Step 2:** Run `pnpm exec vitest run libs/contracts/src/chat/chat.schema.test.ts` → FAIL.
- [ ] **Step 3:** Implement the schemas above; export `ChatFileIdSchema`, `InternalPathSchema` (already re-exported via `index.ts` `export *` of the chat schema — verify).
- [ ] **Step 4:** Re-run → PASS. Also run `pnpm exec tsc -p apps/web/tsconfig.json --noEmit`: the exhaustive `switch` in `apps/web/features/zibby/widgets/ChatWidgetCard.tsx` will now fail its `never` guard — that is expected and fixed in Task 5; if it blocks the commit's typecheck, add temporary `case "file": case "page": return null;` there with a `// Task 5` comment.
- [ ] **Step 5:** Commit `feat(contracts): file and page chat widget kinds`.

### Task 2: API — file registry and raw byte endpoint

**Files:**

- Create: `apps/api/src/files/chat-files.service.ts`, `apps/api/src/files/files.controller.ts`, `apps/api/src/files/files.module.ts`
- Modify: `apps/api/src/chat/chat-gate.service.ts` (export `protectedDirs`, ~L188), `apps/api/src/app.module.ts` (import `FilesModule`)
- Test: `apps/api/src/files/chat-files.service.test.ts`, `apps/api/src/files/files.controller.test.ts`

**Interfaces:**

- Consumes: `ChatFileIdSchema` (Task 1); `dataDir()` from `apps/api/src/shared/data-dir`; `writeFileAtomic`/`safeJson` from `apps/api/src/shared/file-storage`; `protectedDirs()` from chat-gate.
- Produces:
  - `class ChatFilesService` (`@Injectable`, exported from `FilesModule`):
    - `register(path: string): Promise<{ ok: true; fileId: string; path: string } | { ok: false; reason: string }>` — `path` = realpath.
    - `resolve(fileId: string): Promise<string | null>` — realpath if still allowed and a regular file, else null.
    - constructor option for tests: the store path defaults to `join(dataDir(), "chat-files.json")` and the home dir to `os.homedir()`; make both overridable (constructor params with defaults, or protected getters the test subclass overrides — follow whatever the neighbouring services do).
  - `export function fileDenial(realPath: string, home: string, protectedRoots: string[]): string | null` — pure; returns a reason or null. Rules: must be absolute and under `home`; no path segment (relative to `/`) starts with `.`; not inside any `protectedRoots` (compare with trailing separator); basename (lowercased) must not match `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_*`, or contain `credential`, `secret`, `token`.
  - `fileId` = `createHash("sha256").update(realPath).digest("hex").slice(0, 16)`.
  - Store: JSON `Record<string, string>`; writes via `writeFileAtomic`; read lazily, tolerate missing/corrupt file (treat as empty).
  - `FilesController`: raw `@Get("files/:fileId")` (follow `tasks.controller.ts` L135-148 for the `StreamableFile` pattern and how its route prefix maps to `/api/...`; it is a binary stream, so it is not a ts-rest route — same precedent as attachments). Validates `fileId` with `ChatFileIdSchema` (bad → 404), `resolve` (null → 404), content type from extension (a small map; default `application/octet-stream`; `.md` → `text/markdown; charset=utf-8`, text/code list → `text/plain; charset=utf-8`, `.html/.htm` → `text/html; charset=utf-8`, `.svg` → `image/svg+xml`), `disposition: inline; filename="<basename>"`, and sets header `Content-Security-Policy: sandbox` on the response (`@Res({ passthrough: true })` + `res.setHeader`).

- [ ] **Step 1: Failing tests** (`chat-files.service.test.ts`, using a tmp dir as fake home, `mkdtemp`):
  - `fileDenial` returns null for `<home>/proj/out/report.md`; non-null for `<home>/.ssh/id_rsa`, `<home>/repo/.env`, `<home>/repo/.git/config`, `<home>/x/aws-credentials.json`, `<home>/k/server.pem`, `/etc/hosts` (outside home), `<protected>/state.json`.
  - `register` on a real tmp file returns `ok:true` with a 16-hex `fileId`; registering twice returns the same id; `register` on a directory and on a missing path → `ok:false`.
  - `resolve(id)` returns the path; after replacing the file by a symlink to `<home>/.ssh/key` → `null`; after deleting → `null`; unknown id → `null`.
  - Persistence: a second service instance over the same store path resolves an id registered by the first.
- [ ] **Step 2:** `pnpm exec vitest run apps/api/src/files --project api` → FAIL.
- [ ] **Step 3:** Implement service + `fileDenial`; export `protectedDirs` from chat-gate (no behaviour change).
- [ ] **Step 4: Controller test** (`files.controller.test.ts`, instantiate controller with a stub service — follow the style of an existing controller test in `apps/api/src/tasks/` or `apps/api/src/chat/`): a registered `.html` returns `text/html` with `Content-Security-Policy: sandbox`; `.png` → `image/png`; unknown id → `NotFoundException`; malformed id `"../x"` → `NotFoundException`.
- [ ] **Step 5:** Implement controller + `FilesModule` (`providers: [ChatFilesService]`, `exports: [ChatFilesService]`, `controllers: [FilesController]`), register in `app.module.ts`. Run tests → PASS. Check API tsc shows no new errors.
- [ ] **Step 6:** Commit `feat(api): chat file registry and raw file endpoint`.

### Task 3: API — `show_file` and `open_page` chat tools, persona

**Files:**

- Modify: `apps/api/src/chat/chat-mcp.controller.ts` (next to `open_url`, ~L495), the chat module that provides `ChatMcpController` (import `FilesModule`), `apps/api/src/chat/chat-session.service.ts` (skip list ~L983-990), `apps/api/src/chat/chat-persona.ts` (tool guidance ~L83-100)
- Test: `apps/api/src/chat/chat-mcp.controller.test.ts`, and the persona test if one asserts tool lists (grep `chat-persona` tests)

**Interfaces:**

- Consumes: `ChatFilesService.register` (Task 2), `ChatWidgetSchema` `file`/`page` (Task 1), `this.toolResults.pushWidget(conversationId, widget): boolean`.
- Produces: MCP tools
  - `show_file { path: string, title?: string }` — description: "Show a file to the operator: a card in the thread that opens the file (image, markdown, text/code, html) in the side panel. Use it after you create or write a file, or when asked to show one. Absolute path." Flow: `register(path)` → on `ok:false` `errorText("Cannot show this file: <reason>")`; parse `{kind:"file", fileId, path: realPath, title?}` with `ChatWidgetSchema`; `pushWidget`; false → `errorText("No chat turn is in flight — the file could not be shown.")`; success → `text("The file <path> is now shown to the operator in the thread.")`.
  - `open_page { path: string, title?: string }` — description: "Open a ZibbyOS screen next to the chat (e.g. Mozek `/knowledge/brain`, autonomy levels `/governance/autonomy`). Internal app path only, starting with '/'." Invalid → `errorText("Invalid page: only an internal ZibbyOS path starting with '/' can be opened.")`.
  - Both names added to the "widget itself is the event" skip list in `chat-session.service.ts`.
  - Persona: one short bullet per tool in the tool section, plus a compact route list for `open_page`: `/dashboard/inbox` (Přehled), `/knowledge/brain` (Mozek), `/governance/autonomy` (Úrovně autonomie), `/governance/gates` (Pravidla), `/activity/runs` (Běhy), `/activity/approvals` (Schválení), `/activity/pull-requests`, `/work/tasks`, `/work/goals`, `/work/automations`, `/work/workflows`, `/projects`, `/companies`, `/teams`, `/system/settings`. Verify each against `apps/web/app/(company)/**/page.tsx` before writing it; drop any that doesn't exist.

- [ ] **Step 1: Failing tests** in `chat-mcp.controller.test.ts` (follow the existing `open_url` tests' harness): `show_file` with a path the stubbed `ChatFilesService.register` accepts pushes `{kind:"file", fileId, path}`; a rejected path returns an error result and pushes nothing; `open_page` with `/knowledge/brain` pushes `{kind:"page", path:"/knowledge/brain"}`; with `//evil.com` → error, nothing pushed.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run `chat-mcp.controller.test.ts`, `chat-session.service.test.ts`, and any persona test → PASS.
- [ ] **Step 5:** Commit `feat(chat): show_file and open_page tools`.

### Task 4: Web — side-panel state for file and page

**Files:**

- Modify: `apps/web/features/chat/ChatContext.tsx`
- Create: `apps/web/features/files/fileUrl.ts` (+ `fileUrl.test.ts`)
- Test: `apps/web/features/chat/ChatContext.test.tsx`

**Interfaces:**

- Produces:
  - `export interface OpenFile { fileId: string; path: string; title?: string }`, `export interface OpenPage { path: string; title?: string }`.
  - `ChatStore` gains `file: OpenFile | null; openFile(f: OpenFile): void; closeFile(): void; page: OpenPage | null; openPage(p: OpenPage): void; closePage(): void`.
  - Same pattern as `web`: conversation-scoped; every `open*` (canvas, web, detail, file, page) nulls all the other four slices; `openFile`/`openPage` reset mode to `"split"`.
  - `fileUrl.ts`: `chatFileUrl(fileId: string): string` → `${API_URL}/files/${fileId}` (check how `API_URL` ends — it already includes `/api` or not; match what the attachments links / `apiClient` produce so the result hits Task 2's route). `fileKind(path: string): "image" | "markdown" | "html" | "text" | "other"` from the extension lists in Global Constraints (case-insensitive). `fileName(path: string): string` (basename).

- [ ] **Step 1: Failing tests**: `fileKind` for `a.PNG`→image, `b.md`→markdown, `c.htm`→html, `d.tsx`→text, `e.pdf`→other, `noext`→other; `chatFileUrl("0123456789abcdef")` ends with `/files/0123456789abcdef`. ChatContext: `openFile` clears an open web/canvas/detail and vice versa (`openWeb` clears file and page); `openPage` sets mode split; slices hide after the conversation changes (copy the existing web-slice test).
- [ ] **Step 2:** Run (`--project web-components` for ChatContext; plain `fileUrl.test.ts` may belong to `web-components` too — use whichever project picks it up) → FAIL. **Step 3:** Implement. **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(web): chat side-panel slices for files and pages`.

### Task 5: Web — `FileWidgetCard` and `PageWidgetCard`

**Files:**

- Create: `apps/web/features/zibby/widgets/FileWidgetCard.tsx`, `PageWidgetCard.tsx` (+ `.test.tsx` each)
- Modify: `apps/web/features/zibby/widgets/ChatWidgetCard.tsx` (switch; remove any Task 1 placeholder), `apps/web/i18n/messages/{cs,en}.json`

**Interfaces:**

- Consumes: `OpenFile`/`openFile`, `OpenPage`/`openPage`, `useOptionalChat` (Task 4); `chatFileUrl`, `fileName` (Task 4); DS `FilePreview` / `iconForFile`, `Card`, `Button`, `TextLink`, `Icon`; `useIsPhone`.
- Produces: `FileWidgetCardTestId { Root = "file-widget-card", Open = "file-widget-card-open", Link = "file-widget-card-link" }`, `PageWidgetCardTestId { Root = "page-widget-card", Open = "page-widget-card-open", Link = "page-widget-card-link" }`.
- Layout mirrors `WebWidgetCard`: icon (`iconForFile(name)` for files, a page/layout icon for pages — pick an existing `IconName`), title (`widget.title ?? fileName(path)` / `widget.title ?? path`), second line = path. `inPanel = !phone && chat !== null` (no desktop bridge needed). In panel: Button "Otevřít"/"Open" → `chat.openFile({fileId, path, title})` / `chat.openPage({path, title})`. Else: file → `TextLink href={chatFileUrl(fileId)} target="_blank" rel="noopener noreferrer"`; page → `TextLink href={path}` (Next `Link` behaviour is fine).
- i18n keys: `zibby.file.card.open`, `zibby.file.card.openInBrowser`, `zibby.page.card.open`, `zibby.page.card.openInApp` (cs: "Otevřít", "Otevřít v prohlížeči", "Otevřít", "Přejít na stránku").

- [ ] **Step 1: Failing tests** (copy `WebWidgetCard.test.tsx` setup): with a chat provider and non-phone, clicking Open calls `openFile` with `{fileId, path, title}` / `openPage`; without a provider, the Link is rendered with the right `href`; the title falls back to the basename / path.
- [ ] **Step 2:** FAIL. **Step 3:** Implement + wire `case "file"` / `case "page"` in `ChatWidgetCard`. **Step 4:** Run both card tests + `ChatWidgetCard.test.tsx` → PASS; web tsc clean.
- [ ] **Step 5:** Commit `feat(web): chat file and page cards`.

### Task 6: Web — `ZibbyFilePanel`, `ZibbyPagePanel`, host wiring

**Files:**

- Create: `apps/web/features/zibby/ZibbyFilePanel.tsx`, `apps/web/features/zibby/ZibbyPagePanel.tsx` (+ `.test.tsx` each)
- Modify: `apps/web/features/zibby/ZibbyHost.tsx` (`side` prop chain ~L505-531), i18n catalogs

**Interfaces:**

- Consumes: Task 4 (`file`, `page`, `closeFile`, `closePage`, `canvasMode`, `setCanvasMode`, `fileKind`, `chatFileUrl`, `fileName`); DS `Markdown`, `CodeBlock`, `FilePreview`, `IconButton`, `Container`, `Stack`, `Typography`; reuse the header/toolbar look of `ZibbyWebPanel.tsx` (expand ↔ split via `full` / `onToggleFull`, close).
- Produces:
  - `ZibbyFilePanel({ file, full, onToggleFull, onClose }: ZibbyFilePanelProps)`; `ZibbyFilePanelTestId { Root, Image, Markdown, Html, Text, Other, Error, Close, Expand, OpenRaw }` (kebab values `zibby-file-panel-…`).
    - Body by `fileKind(file.path)`: image → `<img src={chatFileUrl} alt={name}>` (DS has no image primitive; use the raw element with Container sizing, `object-fit` via a className-free DS prop if available, else the eslint-disable pattern); markdown → fetch text, DS `Markdown variant="prose"`; text → fetch text, DS `CodeBlock`; html → `<iframe sandbox="" src={chatFileUrl} title={name}>` (empty `sandbox` = no scripts, no same-origin); other → DS `FilePreview` with `href`.
    - Text fetch: a `useQuery` in `apps/web/features/files/queries/useChatFileTextQuery.ts` (`getChatFileTextQueryKey(fileId)`), plain `fetch(chatFileUrl(id))`, reads `res.text()`, truncates to 1_048_576 chars and flags `truncated` (show a short "Zobrazen jen začátek souboru" note). Non-OK → error state with `Error` testid ("Soubor nelze načíst").
  - `ZibbyPagePanel({ page, full, onToggleFull, onClose }: ZibbyPagePanelProps)`; `ZibbyPagePanelTestId { Root, Frame, OpenInApp, Close, Expand }`. Body: `<iframe src={page.path} title={page.title ?? page.path}>` filling the panel. OpenInApp → `router.push(currentFramePath)` (read `frameRef.current?.contentWindow?.location.pathname + search` in a try/catch, fall back to `page.path`) then `onClose()`.
  - `ZibbyHost` `side` chain order: canvas → detail → file → page → web (all `!compact`). `onSideDismiss` / close handlers call the matching `close*`.

- [ ] **Step 1: Failing tests**: file panel renders `Image` for `.png` with `src` ending `/files/<id>`; `Html` iframe has attribute `sandbox=""` and no `allow-scripts`; markdown fetch mocked (`vi.stubGlobal("fetch", …)`) renders the text in `Markdown`; failed fetch → `Error`; `.pdf` → `Other`. Page panel renders `Frame` with `src="/knowledge/brain"`; Close calls `onClose`. `ZibbyHost.test.tsx`: with a file open the file panel is in the side slot (extend an existing side-slot test).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** Run the three tests → PASS; web tsc clean.
- [ ] **Step 5:** Commit `feat(web): file viewer and page panels beside the chat`.

### Task 7: Web — embedded mode (app inside the page panel)

**Files:**

- Create: `apps/web/hooks/useIsEmbedded.ts` (+ test)
- Modify: `apps/web/components/layout/AppShell/AppShell.tsx`, `apps/web/app/providers.tsx` (or wherever `BootSplash` mounts), `AppShell.test.tsx`

**Interfaces:**

- Produces: `useIsEmbedded(): boolean` — `false` on the server and first render, then `window.self !== window.top` (wrap in try/catch → `true` on a cross-origin access error). Use `useSyncExternalStore` with a server snapshot of `false` so there is no hydration mismatch.
- `AppShell`: when embedded, render only the page content inside a minimal scroll container (no nav, rail, top bar, `ZibbyHost`, voice, new-task UI). Keep the providers the page itself needs (e.g. `CatalogProvider` if pages read from it — check what `ChatProvider`/`CatalogProvider`/`VoiceProvider`/`NewTaskProvider` are used for; keep any a page may call `useX()` on, drop only the overlay/voice UI). `BootSplash` renders nothing when embedded.
- Because detection is `window.self !== window.top`, it holds across in-frame client navigation (Review Focus #5).

- [ ] **Step 1: Failing tests**: `useIsEmbedded` returns true when `window.top` is stubbed to a different object (`Object.defineProperty(window, "top", { value: {}, configurable: true })`, restore after); AppShell with embedded = true does not render the nav / Zibby host testids and still renders children; not embedded renders them as before.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** Run `AppShell.test.tsx`, the hook test, `ZibbyHost.test.tsx` → PASS; web tsc clean.
- [ ] **Step 5:** Commit `feat(web): embedded app shell for the chat page panel`.

### Task 8: Docs and final validation

**Files:**

- Modify: whichever doc lists chat MCP tools / widget kinds (`grep -rln "open_url" docs/ apps/api/src/chat/*.md` — add `show_file`, `open_page`, widget kinds `file`/`page`, and the `GET /api/files/:fileId` endpoint with its denial rules).

- [ ] **Step 1:** Update the doc(s).
- [ ] **Step 2:** Run scoped suites: `pnpm exec vitest run apps/api/src/files apps/api/src/chat --project api`, `pnpm exec vitest run apps/web/features/zibby apps/web/features/chat apps/web/features/files apps/web/components/layout --project web-components`, contracts chat test; web tsc; api tsc (no new errors); `pnpm exec eslint` on all touched files. Expected: all green.
- [ ] **Step 3:** Commit `docs(chat): file and page cards`.
