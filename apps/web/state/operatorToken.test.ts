import { afterEach, beforeEach, expect, it } from "vitest";
import {
  OPERATOR_TOKEN_STORAGE_KEY,
  operatorTokenStorageKey,
  readOperatorToken,
  writeOperatorToken,
} from "./operatorToken";

beforeEach(() => localStorage.clear());
afterEach(() => {
  delete (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop;
});
it("round-trips and trims the token", () => {
  writeOperatorToken("  abc  ");
  expect(localStorage.getItem(OPERATOR_TOKEN_STORAGE_KEY)).toBe("abc");
  expect(readOperatorToken()).toBe("abc");
});
it("clears on empty input and reads empty when unset", () => {
  writeOperatorToken("x");
  writeOperatorToken("");
  expect(readOperatorToken()).toBe("");
});
it("in remote mode uses a per-instance key and leaves the local one alone", () => {
  writeOperatorToken("local");
  (window as unknown as { zibbyDesktop: unknown }).zibbyDesktop = {
    target: {
      mode: "remote",
      apiUrl: "https://h.ts.net",
      instanceId: "inst-1",
      name: "H",
      localName: null,
    },
  };
  expect(operatorTokenStorageKey()).toBe("zibby.operatorToken.inst-1");
  expect(readOperatorToken()).toBe("");
  writeOperatorToken("remote");
  expect(localStorage.getItem("zibby.operatorToken.inst-1")).toBe("remote");
  expect(localStorage.getItem(OPERATOR_TOKEN_STORAGE_KEY)).toBe("local");
});
it.each([null, ""])(
  "in remote mode with no instanceId (%j) fails closed: no key, nothing read or written",
  (instanceId) => {
    writeOperatorToken("local");
    (window as unknown as { zibbyDesktop: unknown }).zibbyDesktop = {
      target: {
        mode: "remote",
        apiUrl: "https://h.ts.net",
        instanceId,
        name: "H",
        localName: null,
      },
    };
    expect(operatorTokenStorageKey()).toBeNull();
    expect(readOperatorToken()).toBe("");
    writeOperatorToken("remote");
    writeOperatorToken("");
    expect(localStorage.getItem(OPERATOR_TOKEN_STORAGE_KEY)).toBe("local");
    expect(localStorage.length).toBe(1);
  },
);
