import { type FakeReply, fakeSite } from "./fake-fastshare";

/** Trimmed from the answers captured with curl on 2026-12-27; signed queries are replaced by `x`. */
export const PAGE_URL = "https://hellspy.to/video/a70cdb3e31940ccd/7954733";
export const API_URL = "https://api.hellspy.to/gw/video/7954733/a70cdb3e31940ccd";
export const SEARCH_URL =
  "https://api.hellspy.to/gw/search?query=big%20buck%20bunny&offset=0&limit=50";
export const STREAM_SIZE = 315813828;

export const stream = (label: string) => `https://sixseven.onecdn1.net/file.mp4?${label}=x`;

export const video = (
  conversions: Record<string, string> = {
    "480": stream("480"),
    "720": stream("720"),
    "1080": stream("1080"),
  },
) => ({
  objectType: "GWVideo",
  id: 7954733,
  title: "big_buck_bunny_1080p_surround",
  fileHash: "a70cdb3e31940ccd",
  size: 928670754,
  duration: 596,
  filename: "big_buck_bunny_1080p_surround.avi",
  conversions,
  subtitles: [],
});

export const searchItem = (id: number, fileHash: string, title: string) => ({
  objectType: "GWSearchVideo",
  id,
  title,
  fileHash,
  size: 928670754,
  duration: 596,
});

export const searchResults = {
  items: [
    searchItem(7954733, "a70cdb3e31940ccd", "big_buck_bunny_1080p_surround"),
    searchItem(1, "../x", "not a hash"),
  ],
  offset: "0",
  limit: "50",
};

/** The API, and a CDN that serves a range. */
export const hellspySite = (body: unknown = video()) =>
  fakeSite((url): FakeReply => {
    if (url.href === API_URL) return { body: JSON.stringify(body) };
    if (url.hostname === "sixseven.onecdn1.net")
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
