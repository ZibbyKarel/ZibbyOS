import "reflect-metadata";
import { type RequestListener, createServer } from "node:http";
import { writeHeapSnapshot } from "node:v8";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { generateOpenApi } from "@ts-rest/open-api";
import * as swaggerUi from "swagger-ui-express";
import { apiContract } from "./api-contract";
import { AppModule } from "./app.module";
import { applyInstanceAuth } from "./instance-auth/apply-instance-auth";
import { allowedOrigins, requireInstanceToken } from "./instance-auth/instance-token.guard";
import { InstanceTokenService } from "./instance-auth/instance-token.service";
import { createCanvasServer } from "./canvas/canvas-server";
import { CanvasStore } from "./canvas/canvas.store";
import {
  recipesDir,
  resolveDataRoot,
  resolveRecipesRoot,
  resolveVaultDir,
} from "./shared/data-dir";
import { hydrateDirs } from "./shared/icloud-hydrate";
import { installGithubFetchAudit } from "./shared/github-audit";
import { warnLegacyRecipesLayout, warnRecipesLinkFallback } from "./shared/legacy-recipes-layout";
import { recipesCloneTarget, syncRecipes } from "./recipes-sync/recipes-sync";
import { initInstanceRole } from "./shared/instance-role";
import { checkRemovedEnv } from "./shared/removed-env";
import { LoggerService } from "./shared/logging/logger.service";
import { migrateWorkflowRename } from "./shared/migrations/workflow-rename";
import { migrateAccounts } from "./shared/migrations/accounts";
import { migrateMachineSettings } from "./shared/migrations/machine-settings";
import { automationsStateFile, companiesStateFile, mcpStateFile } from "./shared/machine-state";

async function bootstrap(): Promise<void> {
  // First, before anything boots or writes: an old `.env` must not be ignored silently.
  checkRemovedEnv(process.env, (m) => Logger.warn(m, "Bootstrap"));

  // Audit every GitHub API request (NDJSON) before any module captures `fetch`.
  installGithubFetchAudit();

  // Default to 3333 (Phase 8.3) so the launchd plist can omit PORT and dev keeps
  // working — `Number(undefined)` was NaN. An explicit PORT (or a .env value) wins.
  const port = Number(process.env.PORT ?? 3333);

  // Decide primary vs. secondary BEFORE any module boots: the role gates every
  // tick watcher, the Slack listener and boot-time run recovery (shared/instance-role).
  const role = initInstanceRole({ port });
  Logger.log(`instance role: ${role} (data root ${resolveDataRoot()})`, "Bootstrap");

  // The pipeline → workflow rename moved/rewrote persisted data: migrate once,
  // BEFORE any module reads the data root (idempotent; a failure must not stop boot).
  // Only the primary migrates — a secondary never rewrites shared data on boot.
  if (role === "primary")
    await migrateWorkflowRename(resolveDataRoot(), (m) => new Logger("Migration").log(m)).catch(
      (err: unknown) =>
        new Logger("Migration").error(`workflow-rename migration failed: ${String(err)}`),
    );

  // Accounts model: integrations are owned by a company or the operator, never a project.
  // Same contract as above — once, primary only, before any store parses the files.
  if (role === "primary")
    await migrateAccounts(resolveDataRoot(), (m) => new Logger("Migration").log(m)).catch(
      (err: unknown) => new Logger("Migration").error(`accounts migration failed: ${String(err)}`),
    );

  // Fresh machine: clone recipes before the stores resolve their dirs.
  const bootCloned = role === "primary" && !!recipesCloneTarget(resolveRecipesRoot());
  if (bootCloned) await syncRecipes(resolveRecipesRoot(), new Logger("RecipesSync"));
  // An old flat recipes layout is silently read as empty: say so loudly (read-only check).
  warnLegacyRecipesLayout(resolveRecipesRoot(), (m) => new Logger("Recipes").error(m));
  warnRecipesLinkFallback(resolveRecipesRoot(), (m) => new Logger("Recipes").warn(m));

  // iCloud may have evicted recipes/vault files; the first read then fails with ETIMEDOUT
  // and a store's onModuleInit would reject. Materialise them first (never throws).
  const hydrated = await hydrateDirs([resolveRecipesRoot(), resolveVaultDir()], {
    onProgress: (done, total) => {
      if (done === total || done % 50 === 0)
        Logger.log(`iCloud hydrate ${done}/${total} files`, "Bootstrap");
    },
  });
  if (hydrated.failed.length > 0)
    Logger.warn(`iCloud hydrate: ${hydrated.failed.length} file(s) unreadable`, "Bootstrap");

  // "Switched on" moved from the recipes to the data root: copy once on a machine that
  // already ran, before the scheduler reads anything. On failure everything stays off.
  if (role === "primary")
    await migrateMachineSettings(
      {
        dataRoot: resolveDataRoot(),
        automationsDir: recipesDir("automations"),
        mcpDir: recipesDir("mcp-servers"),
        companiesDir: recipesDir("companies"),
        automationsState: automationsStateFile(),
        mcpState: mcpStateFile(),
        companiesState: companiesStateFile(),
      },
      (m) => new Logger("Migration").log(m),
    ).catch((err: unknown) =>
      new Logger("Migration").error(`machine settings migration failed: ${String(err)}`),
    );

  // bodyParser: false drops Nest's default urlencoded parser: nothing posts forms to the API,
  // and a parsed form body is what let a cross-origin <form> drive a JSON route.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  // todo-39: every /api route needs this machine's instance token (header or cookie),
  // except the @SkipInstanceAuth() ones. See docs/api/instance-auth.md.
  applyInstanceAuth(app);

  // Raise the JSON body limit above the Express default (100 kb): entity avatars /
  // project logos are sent inline as base64 `data:image/*` URIs on PATCH bodies, and a
  // 2 MB image is ~2.8 MB of base64 — the default rejected even a 184 KB image with a
  // `PayloadTooLargeError`. 5 MB fits a ~2 MB image plus JSON overhead while staying a
  // sane DoS backstop; the schema-level AVATAR_MAX (~2 MB) is the real cap.
  app.useBodyParser("json", { limit: "5mb" });

  // The web app (Next.js, default :3000) is a different origin than this API
  // (:3333), so the browser needs CORS to read any response — plain fetch and a
  // future EventSource alike. Origins come from CORS_ORIGIN (comma-separated);
  // default to the local Next dev server. `credentials` lets the browser send the
  // instance cookie (todo-39); the origin list stays explicit, never reflective.
  app.enableCors({
    origin: allowedOrigins(),
    credentials: true,
  });

  // Human-facing OpenAPI doc derived from the contracts — a generated artifact,
  // not a source of truth. Served at /docs for inspection.
  const document = generateOpenApi(
    apiContract,
    { info: { title: "z.i.b.b.y API", version: "1.0.0" } },
    { setOperationId: true },
  );
  // Behind the instance token like every /api route (Express middleware, so the Nest guard
  // does not reach it). Header only: the instance cookie is scoped to /api.
  app.use(
    "/docs",
    requireInstanceToken(app.get(InstanceTokenService)),
    swaggerUi.serve,
    swaggerUi.setup(document),
  );

  // Phase 12.3: arm NestJS shutdown hooks so every service's `onModuleDestroy`
  // (the run/verifier reapers) actually fires on SIGTERM — under `ts-node-dev
  // --respawn` and launchd a restart is a signal, not an `app.close()`, and
  // detached children would otherwise orphan and accumulate RAM.
  app.enableShutdownHooks();

  // A long-running daemon polls third-party channels (IMAP/Slack/…) whose client
  // libraries can reject a promise we don't own — e.g. a Gmail socket dropped after
  // the greeting surfaces as an `imapflow` rejection outside any `await` we control.
  // Route those through the structured logger (with the reason) instead of letting
  // `ts-node-dev`/launchd print a raw stack or treat it as fatal. The per-integration
  // watcher already stamps `lastError`; this is the floor for everything else, so the
  // process never dies silently on a stray library rejection (Law 5: always answerable).
  const log = app.get(LoggerService).child("UnhandledRejection");
  process.on("unhandledRejection", (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    log.error("unhandled promise rejection", { error: err.message, stack: err.stack });
  });

  // Opt-in heap-snapshot trigger for diagnosing a live retention leak. With
  // `HEAP_SNAPSHOT_ON_SIGUSR2=1`, `kill -USR2 <pid>` writes a `.heapsnapshot` to
  // the cwd; two snapshots a few minutes apart, diffed in Chrome DevTools by
  // retained size, name what is actually being held — the decisive step for a
  // gradual leak that survives compaction. Gated (and off by default) because
  // `ts-node-dev --respawn` claims SIGUSR2 for its own restart; attach this only
  // on the compiled production process (the launchd/`node dist` path).
  if (process.env.HEAP_SNAPSHOT_ON_SIGUSR2 === "1") {
    const snap = app.get(LoggerService).child("HeapSnapshot");
    process.on("SIGUSR2", () => {
      try {
        const file = writeHeapSnapshot();
        snap.warn("wrote heap snapshot", { file });
      } catch (err) {
        snap.error("heap snapshot failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  // Loopback by default: the web, the desktop app, `tailscale serve` and every agent callback
  // reach the API on localhost. ZIBBY_API_HOST (e.g. `0.0.0.0`) opts into another interface,
  // such as a direct `http://100.x:<port>` tailnet remote.
  const apiHost = process.env.ZIBBY_API_HOST;
  await app.listen(port, apiHost ?? "127.0.0.1");
  // Non-blocking two-way recipes sync; skipped under a test/override data dir so it never touches a dev checkout.
  if (role === "primary" && !bootCloned && !process.env.ZIBBY_DATA_DIR && !process.env.VITEST)
    void syncRecipes(resolveRecipesRoot(), new Logger("RecipesSync"));
  Logger.log(
    `api listening on http://${apiHost ?? "127.0.0.1"}:${port} (docs at /docs)`,
    "Bootstrap",
  );
  if (!apiHost) {
    // `localhost` resolves to ::1 as well as 127.0.0.1, and a client (the claude/opencode CLIs)
    // may try only one: answer on the IPv6 loopback too. A host without IPv6 just logs it.
    const v6 = createServer(app.getHttpAdapter().getInstance() as RequestListener);
    v6.on("error", (err: Error) =>
      Logger.warn(`no IPv6 loopback listener: ${err.message}`, "Bootstrap"),
    );
    v6.listen(port, "::1");
    app
      .getHttpAdapter()
      .getHttpServer()
      .on("close", () => v6.close());
  }

  // The canvas listener (a second origin for model-authored pages). Started here, never in
  // onModuleInit — e2e suites boot AppModule many times and must not bind a port.
  const canvasPort = Number(process.env.CANVAS_PORT ?? port + 1);
  const canvasServer = createCanvasServer(app.get(CanvasStore));
  canvasServer.on("error", (err: NodeJS.ErrnoException) => {
    Logger.warn(
      err.code === "EADDRINUSE"
        ? `canvas port ${canvasPort} is taken — canvases will not be served`
        : `canvas server error: ${err.message}`,
      "Bootstrap",
    );
  });
  // Loopback only: model-authored pages may carry personal data, and the phone reaches them
  // through `tailscale serve` (which proxies to localhost), never over the LAN directly.
  const canvasHost = process.env.CANVAS_HOST ?? "127.0.0.1";
  canvasServer.listen(canvasPort, canvasHost, () =>
    Logger.log(`canvas listening on http://${canvasHost}:${canvasPort}`, "Bootstrap"),
  );
  app
    .getHttpAdapter()
    .getHttpServer()
    .on("close", () => canvasServer.close());
}

void bootstrap();
