import { Module } from "@nestjs/common";
import { dataDir } from "../shared/data-dir";
import { DownloadEventsService } from "./download-events.service";
import {
  DOWNLOAD_TRANSPORT,
  DownloadHttp,
  type DownloadTransport,
  httpsTransport,
} from "./download-http";
import { DownloadsController } from "./downloads.controller";
import {
  DEFAULT_DOWNLOADS_OPTIONS,
  DOWNLOADS_OPTIONS,
  DownloadsService,
} from "./downloads.service";
import { DOWNLOADS_STATE_DIR, DownloadsStore } from "./downloads.store";
import { DOWNLOAD_PROVIDER_FACTORIES } from "./providers";
import { DOWNLOAD_PROVIDERS } from "./providers/provider";

@Module({
  controllers: [DownloadsController],
  providers: [
    { provide: DOWNLOADS_STATE_DIR, useFactory: () => dataDir("downloads") },
    { provide: DOWNLOADS_OPTIONS, useValue: DEFAULT_DOWNLOADS_OPTIONS },
    { provide: DOWNLOAD_TRANSPORT, useFactory: () => httpsTransport() },
    {
      provide: DownloadHttp,
      inject: [DOWNLOAD_TRANSPORT],
      useFactory: (transport: DownloadTransport) => new DownloadHttp(transport),
    },
    {
      provide: DOWNLOAD_PROVIDERS,
      inject: [DownloadHttp],
      useFactory: (http: DownloadHttp) => DOWNLOAD_PROVIDER_FACTORIES.map((make) => make(http)),
    },
    DownloadEventsService,
    DownloadsStore,
    DownloadsService,
  ],
  exports: [DownloadsService, DownloadEventsService],
})
export class DownloadsModule {}
