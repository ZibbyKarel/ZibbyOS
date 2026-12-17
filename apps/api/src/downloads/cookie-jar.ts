const MAX_COOKIES = 30;
const MAX_VALUE = 1_024;

/**
 * The cookies of one attempt on one host: in memory, never stored, gone with the attempt. The
 * caller sends them back only to the host that set them.
 */
export class CookieJar {
  private readonly cookies = new Map<string, string>();

  store(setCookie: readonly string[]): void {
    for (const line of setCookie) {
      const match = /^([!#$%&'*+.^_`|~\w-]{1,64})=([^\s;,"\\]*)/.exec(line);
      const [, name, value] = match ?? [];
      if (name === undefined || value === undefined || value.length > MAX_VALUE) continue;
      if (this.cookies.size < MAX_COOKIES || this.cookies.has(name)) this.cookies.set(name, value);
    }
  }

  /** The `cookie` header, or nothing when the jar is empty. */
  headers(): Record<string, string> {
    if (this.cookies.size === 0) return {};
    return { cookie: [...this.cookies].map(([n, v]) => `${n}=${v}`).join("; ") };
  }
}
