import type { DownloadHttp } from "../download-http";
import { DirectProvider } from "./direct.provider";
import { FastshareProvider } from "./fastshare.provider";
import { HellspyProvider } from "./hellspy.provider";
import { PrehrajtoProvider } from "./prehrajto.provider";
import type { DownloadProvider } from "./provider";
import { SdilejProvider } from "./sdilej.provider";
import { WebshareProvider } from "./webshare.provider";

/** Every supported hoster; the first match takes a link. Add a provider by adding a line above `DirectProvider`. */
export const DOWNLOAD_PROVIDER_FACTORIES: readonly ((http: DownloadHttp) => DownloadProvider)[] = [
  (http) => new WebshareProvider(http),
  (http) => new FastshareProvider(http),
  (http) => new SdilejProvider(http),
  (http) => new PrehrajtoProvider(http),
  (http) => new HellspyProvider(http),
  (http) => new DirectProvider(http),
];
