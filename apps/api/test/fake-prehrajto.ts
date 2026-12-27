import { type FakeReply, fakeSite } from "./fake-fastshare";

/** Trimmed from the pages captured with curl on 2026-12-27; paths shortened, tokens replaced by `x`. */
export const PAGE_URL = "https://prehraj.to/big-buck-bunny-1080p/596a585a36979";
export const SEARCH_URL = "https://prehraj.to/hledej/big%20buck%20bunny";

const QUERY = "token=x&expires=x&sparams=token%2Cpath%2Cexpires&signature=x";
export const stream = (label: string) =>
  `https://pf-storage2.premiumcdn.net/2443613/${label}.mp4?${QUERY}`;
export const CDN_URL = `https://prg-c10-storage2.premiumcdn.net/2443613/1080p.mp4?${QUERY}`;
export const STREAM_SIZE = 315813828;

export const source = (label: string, extra = "") =>
  `{ file: "${stream(label)}", label: '${label}'${extra} }`;

export const filePage = (
  sources = [source("480p", ", default: true"), source("720p"), source("1080p")],
) => `<!DOCTYPE html><html><body>
<div class="video-wrap" id="video-wrap" itemprop="video" itemscope itemtype="https://schema.org/VideoObject">
<meta itemprop="duration" content="00:09:56" />
<meta itemprop="name" content="Big_Buck_Bunny_1080p" />
<meta itemprop="contentUrl" content="${stream("480p")}" />
</div>
<script>
            var sources = [
                    ${sources.join("\n                ,\n                    ")}
            ];
            var tracks = [
            ];
</script>
<script>
            var videos = [];
                videos.push({ src: "${stream("2160p")}", type: 'video/mp4', res: '2160', label: '2160p' });
            var sources = {
                'videos': videos,
                'tracks': tracks
            };
</script></body></html>`;

export const searchItem = (href: string, title: string) => `
        <a class="video video--small video--link"
           href="${href}"
           title="${title}">
                <div class="video__header"></div></a>`;

export const searchPage = (...items: string[]) => `<!DOCTYPE html><html><body>
<h1 class="h2 title margin-bottom-0"><span class="hide-for-large">big buck bunny</span></h1>
<a href="#video-search-filters" class="hidden" data-dialog-open="video-search-filters"></a>
${items.join("")}</body></html>`;

export const bunnyResults = searchPage(
  searchItem("/big-buck-bunny-1080p/596a585a36979", "Big_Buck_Bunny_1080p"),
  searchItem("https://evil.example/x/596a585a36979", "elsewhere"),
);

/** The page, and a CDN that redirects once like the real one and serves a range. */
export const prehrajtoSite = (page = filePage()) =>
  fakeSite((url): FakeReply => {
    if (url.href === PAGE_URL) return { body: page };
    if (url.hostname === "pf-storage2.premiumcdn.net")
      return {
        status: 302,
        headers: { location: url.href.replace("pf-storage2", "prg-c10-storage2") },
      };
    if (url.hostname === "prg-c10-storage2.premiumcdn.net")
      return {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-length": "1",
          "content-range": `bytes 0-0/${STREAM_SIZE}`,
        },
        body: "x",
      };
    return { status: 404 };
  });
