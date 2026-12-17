import type { DownloadHttp } from "../download-http";
import { FastshareProvider } from "./fastshare.provider";
import type { DownloadProvider } from "./provider";
import { WebshareProvider } from "./webshare.provider";

/** Every supported hoster. Add a provider by adding a line here. */
export const DOWNLOAD_PROVIDER_FACTORIES: readonly ((http: DownloadHttp) => DownloadProvider)[] = [
  (http) => new WebshareProvider(http),
  (http) => new FastshareProvider(http),
];
