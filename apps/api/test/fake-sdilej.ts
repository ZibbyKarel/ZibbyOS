/** Trimmed from the pages captured with curl on 2026-12-27; tokens are replaced by `x`. */
export const FILE_URL = "https://sdilej.cz/10471809/ubuntu-18.04.1-desktop-amd64.iso";
export const FREE_URL = "https://sdilej.cz/free/index.php?id=10471809";
export const GATE_URL = "https://fastshare.cz/free/?sd=1&u=10471809";
export const DATA_URL = "https://data7.sdilej.cz/sdilej_free.php?h=x";
export const SEARCH_URL = "https://sdilej.cz/ubuntu%20iso/s";

export const filePage = `<!DOCTYPE html><html><body>
<div class="col-md-12 col-sm-12 detail-leftcol">
<h1 style="font-size:23px">ubuntu-18.04.1-desktop-amd64.iso</h1>
<div class="file-meta-badges"><span class="meta-badge"><i class="fas fa-hdd"></i> 2 GB</span></div>
<div class="detail-buttons">
<a href="/cenik" class="btn btn-success">Stáhnout<span class="btn-wrap">rychle</span></a>
<a href="/free/index.php?id=10471809" onclick="showModalForFreeUsers();;countFbSlow();" class="btn btn-danger">Stáhnout<span class="btn-wrap">pomalu</span></a>
</div></div></body></html>`;

/** Served with status 200. */
export const missingPage = `<!DOCTYPE html><html><body><div class="content">
<h1 class="red">Chyba 404 Nenalezeno</h1></div></body></html>`;

/** The gate's answers, both with status 200. */
export const busyBody = `<script type="x-text/javascript">top.location.href='https://sdilej.cz/free-stahovani';</script><script src="/cdn-cgi/scripts/x/cloudflare-static/rocket-loader.min.js" data-cf-settings="x-|49" defer></script>`;
export const goneBody = "Soubor nenalezen.";

const hit = (id: string, slug: string, name: string, size: string, host = "sdilej.cz") => `
<div class="col-md-3 col-sm-3 col-xs-6 videobox" style="padding-top:30px;">
<a href="https://${host}/${id}/${slug}" title="${name}"><img class="img-responsive" src="/img/transparent.png" alt="${name}"></a>
<div class="videobox-desc">
<p class="videobox-title"><a href="https://${host}/${id}/${slug}" title="${name}">${name}</a></p>
<p>${size}</p></div></div>`;

const results = (heading: string, body: string) => `<!DOCTYPE html><html><head>
<style>.videobox-title { margin: 0 }</style></head><body>
<h1 class="search-title">${heading}</h1>${body}</body></html>`;

export const searchHit = hit;
export const searchPage = (...hits: string[]) => results("Ubuntu Iso", hits.join(""));
export const ubuntuResults = searchPage(
  hit("10471809", "ubuntu-18.04.1-desktop-amd64.iso", "ubuntu 18 04 1 desktop amd64 iso", "2GB"),
  // Videos show their length after the size.
  hit("8066239", "big-buck-bunny.mp4", "Big Buck Bunny mp4", "2.2GB / <b>Délka:</b> 09:57 / 1080p"),
  hit("1", "x", "elsewhere", "1GB", "evil.example"),
);
export const noResults = results("Zzqxjvnothing", "<h3>Prázdno jak v ledničce po půlnoci...</h3>");
