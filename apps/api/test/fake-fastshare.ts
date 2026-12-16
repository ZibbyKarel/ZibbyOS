import { Readable } from "node:stream";
import type {
  DownloadTransport,
  TransportRequest,
  TransportResponse,
} from "../src/downloads/download-http";

/** Reduced by hand from the pages seen on 2026-12-16: same markup quirks, no site content. */
export const filePage = (id: string, name: string, extra = "") => `<!DOCTYPE html><html><head>
<title>${name} | FastShare.cloud</title>
<script>var f = '<form method=post action=/free/?u=666>'; document.forms.form.submit();</script></head><body>
<form action="/" id="Search" method="get"><div class="sf_bg" <input type="hidden" name="csrf" value="abc"></form>
<!--<form method=post action=/free/?lang=cs&u=667>-->
<form method=post target="iframe_dwn" name=form id=form action=/free/?lang=cs&u=${id}&r=aHR0cHM6> </div>
<a href="#" onclick="document.forms.form.submit()" id="free-trigger">STAŽENÍ</span><br>ZDARMA</a></form>
<h1 title="${name}" class="section_title video_title text-left float-left">${name}</h1>
<form method=post target="iframe_dwn" name=form id=form action=/free/?lang=cs&u=${id}&r=aHR0cHM6></form>
<form method=post action=/sql.php?process=add_comment&uid=${id}></form>${extra}</body></html>`;

export const CAPTCHA = `<form method=post action=/free/?u=1><img src="/securimage_show.php?x=1"><input name=code></form>`;
export const scriptRedirect = (url: string) => `<script>top.location.href='${url}';</script>\n`;
export const PARALLEL_LIMIT = scriptRedirect("https://fastshare.cloud/free-stahovani");

export const searchPage = `<form action="/" id="Search"></form><input type=hidden id="search_token" value="cb33e410dc9b72ce">`;
const searchItem = (id: string, slug: string, name: string, size: string) =>
  `<li class="search_item" data-file-url="https://fastshare.cloud/${id}/${slug}" data-file-id="${id}">
<a href="https://fastshare.cloud/${id}/${slug}" title="Rychlé stažení"><i class="fa fa-download"></i></a>
<span class="video_time"><i class="fa fa-clock-o"></i></span> <span class="video_time pull-right">${size}</span>
<p><a style=color:black; href="https://fastshare.cloud/${id}/${slug}" onclick="fsc(${id},1)">${name}</a></p></li>`;
export const searchResults = `<style>li{}</style><script>var x='<li data-file-url="https://fastshare.cloud/1/x">';</script>
${searchItem("35", "a-b.tgz", "A &amp; B tgz", "5MB")}
${searchItem("36", "c.avi", "C avi", "1.8GB")}
<li class="search_item" data-file-url="https://evil.example/37/d.avi"><a href="https://evil.example/37/d.avi">D</a></li>`;

export interface FakeReply {
  status?: number;
  headers?: Record<string, string | string[]>;
  body?: string | Buffer;
}
export type FakeRoute = (url: URL, req: TransportRequest) => FakeReply | Promise<FakeReply>;

/** An in-memory site: the injected transport sees real host names, nothing is connected. */
export function fakeSite(route: FakeRoute) {
  const requests: { method: string; url: string; headers: Record<string, string> }[] = [];
  const transport: DownloadTransport = async (url, req): Promise<TransportResponse> => {
    requests.push({ method: req.method, url: url.href, headers: req.headers });
    const { status = 200, headers = {}, body = "" } = await route(url, req);
    return { status, headers, body: Readable.from([Buffer.from(body)]) };
  };
  return { transport, requests };
}

/** The happy path for any file id, one transfer at a time like the real site. */
export class FakeFastshare {
  running = 0;
  peak = 0;
  transfers = 0;
  readonly site = fakeSite(async (url, req) => {
    const id = url.pathname.split("/")[1] ?? "";
    if (url.hostname === "data3.fastshare.cloud") return this.transfer();
    if (req.method === "POST")
      return this.running > 0
        ? { body: PARALLEL_LIMIT }
        : {
            status: 302,
            headers: { location: "https://data3.fastshare.cloud/download_free.php?h=1" },
          };
    return {
      body: filePage(id, `file-${id}.bin`),
      headers: { "set-cookie": ["PHPSESSID=s1; path=/"] },
    };
  });

  private async transfer(): Promise<FakeReply> {
    this.running += 1;
    this.transfers += 1;
    this.peak = Math.max(this.peak, this.running);
    await new Promise((resolve) => setTimeout(resolve, 30));
    this.running -= 1;
    const body = Buffer.alloc(2_000, "x");
    return {
      headers: {
        "content-length": String(body.length),
        "content-type": "application/force-download",
      },
      body,
    };
  }
}
