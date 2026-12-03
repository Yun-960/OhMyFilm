import { describe, expect, it } from "vitest";
import { isLocalDebugEnabled, isLoopbackHostname } from "../src/shared/local-debug.js";

describe("local debug mode", () => {
  it.each([
    [false, "", "", false],
    [false, "https://auth.example", "", false],
    [true, "https://auth.example", "key", false],
    [true, "", "", true],
    [true, "https://auth.example", "", true],
    [true, "", "key", true],
    [true, "  ", "  ", true],
  ] as const)("enables debug only in development with missing auth (%s, %s, %s)", (development, url, key, expected) => {
    expect(isLocalDebugEnabled(development, url, key)).toBe(expected);
  });

  it("restricts the debug fallback to loopback hosts", () => {
    for (const host of ["localhost", "127.0.0.1", "::1", "[::1]"]) expect(isLoopbackHostname(host)).toBe(true);
    for (const host of ["0.0.0.0", "192.168.1.10", "ohmygame.ai", "localhost.example"]) expect(isLoopbackHostname(host)).toBe(false);
  });
});
