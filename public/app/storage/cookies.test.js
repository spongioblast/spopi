// ABOUTME: Tests cookie read and write against document.cookie.
// ABOUTME: Covers public/app/storage/cookies.js.

import { afterEach, describe, expect, test } from "vitest";
import { readCookie, writeCookie } from "./cookies.js";

describe("cookies", () => {
  afterEach(() => {
    writeCookie("spopi-test", "", 0);
  });

  test("round-trips a value", () => {
    writeCookie("spopi-test", "night", 60);
    expect(readCookie("spopi-test")).toBe("night");
  });
});
