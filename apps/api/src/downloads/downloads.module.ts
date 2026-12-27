import { Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { MemoryModule } from "../memory/memory.module";
import { dataDir } from "../shared/data-dir";
import { DOWNLOAD_CREDENTIALS_DIR, DownloadAccountStore } from "./accounts/download-account.store";
import { DownloadAccountsController } from "./accounts/download-accounts.controller";
import { DownloadAccountsService } from "./accounts/download-accounts.service";
import { DownloadCollectorController } from "./download-collector.controller";
import { DownloadCollectorService } from "./download-collector.service";
import { DOWNLOAD_COLLECTOR_DIR, DownloadCollectorStore } from "./download-collector.store";
import { DownloadApprovalService } from "./download-approval.service";
import { DownloadEventsService } from "./download-events.service";
import {
  DOWNLOAD_TRANSPORT,
  DownloadHttp,
  type DownloadTransport,
  httpsTransport,
} from "./download-http";
import { DownloadToolsService } from "./download-tools.service";
import { DownloadsController } from "./downloads.controller";
import {
  DEFAULT_DOWNLOADS_OPTIONS,
  DOWNLOADS_OPTIONS,
  DownloadsService,
} from "./downloads.service";
import { DOWNLOADS_STATE_DIR, DownloadsStore } from "./downloads.store";
import { DOWNLOAD_PROVIDER_FACTORIES } from "./providers";
import { DOWNLOAD_PROVIDERS } from "./providers/provider";
import { TorrentProvider } from "./providers/torrent.provider";
import { ChildTorrentEngine } from "./torrent/child-torrent-engine";
import { TORRENT_ENGINE, type TorrentEngine } from "./torrent/torrent-engine";

/** Also listed in `storedSecretDirs()` (shared/agent-sandbox), which denies it to agents. */
export function resolveDownloadCredentialsDir(): string {
  return process.env.DOWNLOAD_CREDENTIALS_DIR ?? dataDir("download-credentials");
}

/** Also listed in `storedSecretDirs()` (shared/agent-sandbox), which denies it to agents. */
export function resolveDownloadCollectorDir(): string {
  return process.env.DOWNLOAD_COLLECTOR_DIR ?? dataDir("download-collector");
}

@Module({
  imports: [ApprovalsModule, MemoryModule],
  controllers: [DownloadsController, DownloadAccountsController, DownloadCollectorController],
  providers: [
    { provide: DOWNLOADS_STATE_DIR, useFactory: () => dataDir("downloads") },
    { provide: DOWNLOADS_OPTIONS, useValue: DEFAULT_DOWNLOADS_OPTIONS },
    { provide: DOWNLOAD_TRANSPORT, useFactory: () => httpsTransport() },
    {
      provide: DownloadHttp,
      inject: [DOWNLOAD_TRANSPORT],
      useFactory: (transport: DownloadTransport) => new DownloadHttp(transport),
    },
    { provide: TORRENT_ENGINE, useFactory: () => new ChildTorrentEngine() },
    {
      provide: DOWNLOAD_PROVIDERS,
      inject: [DownloadHttp, TORRENT_ENGINE],
      useFactory: (http: DownloadHttp, engine: TorrentEngine) => [
        ...DOWNLOAD_PROVIDER_FACTORIES.map((make) => make(http)),
        new TorrentProvider(engine),
      ],
    },
    { provide: DOWNLOAD_CREDENTIALS_DIR, useFactory: resolveDownloadCredentialsDir },
    { provide: DOWNLOAD_COLLECTOR_DIR, useFactory: resolveDownloadCollectorDir },
    DownloadCollectorStore,
    DownloadCollectorService,
    DownloadAccountStore,
    DownloadAccountsService,
    DownloadEventsService,
    DownloadsStore,
    DownloadsService,
    DownloadApprovalService,
    DownloadToolsService,
  ],
  exports: [DownloadsService, DownloadToolsService, DownloadEventsService],
})
export class DownloadsModule {}
