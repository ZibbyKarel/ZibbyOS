import { INSTANCE_TOKEN_ERROR_CODE } from "@zibby/contracts";
import { expect, it } from "vitest";
import { isInstanceTokenError } from "./instanceAuth";
import { isOperatorTokenError } from "./operatorToken";

const instance401 = { status: 401, body: { message: "x", code: INSTANCE_TOKEN_ERROR_CODE } };
const plain401 = { status: 401, body: { message: "nope" } };

it("an instance 401 is an instance error, not an operator error", () => {
  expect(isInstanceTokenError(instance401)).toBe(true);
  expect(isOperatorTokenError(instance401)).toBe(false);
});

it("a plain 401 is still an operator error, not an instance error", () => {
  expect(isOperatorTokenError(plain401)).toBe(true);
  expect(isInstanceTokenError(plain401)).toBe(false);
});

it("non-401s and non-objects are neither", () => {
  for (const e of [
    new TypeError("Failed to fetch"),
    null,
    "x",
    { status: 403, body: instance401.body },
  ]) {
    expect(isInstanceTokenError(e)).toBe(false);
  }
  expect(isOperatorTokenError(new TypeError("Failed to fetch"))).toBe(false);
});
