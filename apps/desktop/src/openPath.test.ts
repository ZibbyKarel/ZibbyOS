import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ shell: { openPath: vi.fn(async () => "") } }));

const { openPathDenial } = await import("./openPath");

const HOME = "/Users/op";
const file = { isFile: true, mode: 0o644 };

describe("openPathDenial", () => {
  it("allows a plain document under home", () => {
    expect(openPathDenial(`${HOME}/Documents/report.pdf`, HOME, file)).toBeNull();
  });

  it.each([
    ["/etc/hosts", file],
    ["/Users/op2/a.pdf", file],
    [HOME, file],
    [`${HOME}/.ssh/config`, file],
    [`${HOME}/repo/.git/HEAD`, file],
    [`${HOME}/Library/Cookies/x`, file],
    [`${HOME}/k/server.pem`, file],
    [`${HOME}/k/api-token.txt`, file],
    [`${HOME}/Apps/Tool.app`, { isFile: false, mode: 0o755 }],
    [`${HOME}/bin/run.sh`, { isFile: true, mode: 0o755 }],
    [`${HOME}/Desktop/go.command`, file],
    [`${HOME}/Downloads/setup.pkg`, file],
    ["relative/a.pdf", file],
  ])("denies %s", (p, st) => {
    expect(openPathDenial(p, HOME, st)).not.toBeNull();
  });
});
