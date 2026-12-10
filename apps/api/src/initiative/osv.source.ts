import { type InitiativeSeverity, InitiativeSeveritySchema } from "@zibby/contracts";
import { z } from "zod";

/** DI token for the {@link OsvHttp} port (every test injects a fake; none hits the network). */
export const OSV_HTTP = "OSV_HTTP";

const OSV_API = "https://api.osv.dev/v1";

/** The one HTTP seam of the engine: JSON in, parsed JSON out, size- and time-bounded. */
export interface OsvHttp {
  request(method: "GET" | "POST", url: string, body?: unknown): Promise<unknown>;
}

/**
 * The real port: global `fetch` with a timeout, no redirects, and a response size cap enforced
 * while the body streams in (a hostile server cannot make us buffer more than `maxBytes`).
 */
export function fetchOsvHttp(timeoutMs = 15_000, maxBytes = 5 * 1024 * 1024): OsvHttp {
  return {
    async request(method, url, body) {
      const res = await fetch(url, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      if (!res.ok) throw new Error(`OSV ${method} ${new URL(url).pathname} → ${res.status}`);
      if (!res.body) throw new Error("OSV response has no body");
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          throw new Error(`OSV response exceeds ${maxBytes} bytes`);
        }
        chunks.push(value);
      }
      return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    },
  };
}

/** A vulnerability id we accept (GHSA-…, CVE-…, MAL-…, PYSEC-…): it lands in URLs and note ids. */
export const OSV_ID = /^[A-Z][A-Z0-9]{1,15}-[A-Za-z0-9-]{2,48}$/;
/** A version string we accept in frontmatter and summaries. */
export const VERSION = /^\d+\.\d+\.\d+[0-9A-Za-z.+-]{0,40}$/;

/** `POST /v1/querybatch`: `results` is positional to the queries; an empty result is `{}`. */
const BatchSchema = z
  .object({
    results: z.array(
      z
        .object({ vulns: z.array(z.object({ id: z.string() }).passthrough()).optional() })
        .passthrough(),
    ),
  })
  .passthrough();

/** `GET /v1/vulns/{id}` — only the fields the engine uses. */
const VulnSchema = z
  .object({
    id: z.string(),
    summary: z.string().optional(),
    aliases: z.array(z.string()).optional(),
    database_specific: z.object({ severity: z.unknown().optional() }).passthrough().optional(),
    affected: z
      .array(
        z
          .object({
            package: z.object({ name: z.string() }).passthrough().optional(),
            ranges: z
              .array(
                z
                  .object({
                    events: z
                      .array(z.object({ fixed: z.string().optional() }).passthrough())
                      .optional(),
                  })
                  .passthrough(),
              )
              .optional(),
          })
          .passthrough(),
      )
      .optional(),
    references: z.array(z.object({ url: z.string() }).passthrough()).optional(),
  })
  .passthrough();

/** One package version to check. */
export interface PackagePin {
  name: string;
  version: string;
}

/**
 * A vulnerability's details, reduced to validated fields. `summary`, `aliases` and `references`
 * are raw world text: the caller stores them sanitized as data and never acts on them.
 */
export interface VulnDetail {
  id: string;
  severity: InitiativeSeverity | null;
  fixedIn: string[];
  summary: string;
  aliases: string[];
  references: string[];
}

/**
 * A source adapter: turns a list of pins into the vulnerability ids that affect each pin, and an
 * id into its details. I1 has one implementation ({@link OsvSource}).
 */
export interface WatchSourceAdapter {
  readonly kind: "osv";
  /** Validated vulnerability ids per pin, positional to `pins`. */
  query(pins: PackagePin[]): Promise<string[][]>;
  detail(id: string, packageName: string): Promise<VulnDetail>;
}

/** OSV for npm. The request body carries only package names, the ecosystem and versions. */
export class OsvSource implements WatchSourceAdapter {
  readonly kind = "osv" as const;

  constructor(private readonly http: OsvHttp) {}

  async query(pins: PackagePin[]): Promise<string[][]> {
    if (pins.length === 0) return [];
    const raw = await this.http.request("POST", `${OSV_API}/querybatch`, {
      queries: pins.map((p) => ({
        package: { name: p.name, ecosystem: "npm" },
        version: p.version,
      })),
    });
    const { results } = BatchSchema.parse(raw);
    // Positional: a short or long answer would attribute vulnerabilities to the wrong package.
    if (results.length !== pins.length) {
      throw new Error(`OSV returned ${results.length} results for ${pins.length} queries`);
    }
    // ponytail: no `next_page_token` follow-up (>1000 vulns for one version); add when one shows up.
    return results.map((r) => [
      ...new Set((r.vulns ?? []).map((v) => v.id).filter((id) => OSV_ID.test(id))),
    ]);
  }

  async detail(id: string, packageName: string): Promise<VulnDetail> {
    if (!OSV_ID.test(id)) throw new Error("invalid OSV id");
    const v = VulnSchema.parse(await this.http.request("GET", `${OSV_API}/vulns/${id}`));
    if (v.id !== id) throw new Error(`OSV answered ${v.id.slice(0, 64)} for ${id}`);
    const fixedIn = new Set<string>();
    for (const a of v.affected ?? []) {
      if (a.package?.name !== packageName) continue;
      for (const r of a.ranges ?? [])
        for (const e of r.events ?? []) if (e.fixed && VERSION.test(e.fixed)) fixedIn.add(e.fixed);
    }
    return {
      id,
      severity: severityOf(id, v.database_specific?.severity),
      fixedIn: [...fixedIn].slice(0, 5),
      summary: v.summary ?? "",
      aliases: (v.aliases ?? []).filter((a) => OSV_ID.test(a)).slice(0, 10),
      references: (v.references ?? [])
        .map((r) => r.url)
        .filter((u) => /^https?:\/\/\S{1,300}$/.test(u))
        .slice(0, 10),
    };
  }
}

/**
 * GHSA's `database_specific.severity` (case-insensitive). A malicious-package advisory (`MAL-`)
 * carries none and is critical by definition; anything else without a known value is `null`
 * (recorded in the vault, never an alert). No CVSS vector parsing in I1.
 */
export function severityOf(id: string, raw: unknown): InitiativeSeverity | null {
  const parsed = InitiativeSeveritySchema.safeParse(
    typeof raw === "string" ? raw.toLowerCase() : raw,
  );
  if (parsed.success) return parsed.data;
  return id.startsWith("MAL-") ? "critical" : null;
}
