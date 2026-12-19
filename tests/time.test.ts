import { describe, expect, it } from "vitest";
import { relativeTime } from "../src/lib/time";

const NOW = 1_800_000_000_000;

describe("relativeTime", () => {
  it("formats elapsed time in minutes, hours, and days", () => {
    expect(relativeTime(NOW - 20_000, NOW)).toBe("just now");
    expect(relativeTime(NOW - 5 * 60_000, NOW)).toBe("5m ago");
    expect(relativeTime(NOW - 3 * 60 * 60_000, NOW)).toBe("3h ago");
    expect(relativeTime(NOW - 2 * 24 * 60 * 60_000, NOW)).toBe("2d ago");
  });

  it("clamps future timestamps to just now", () => {
    expect(relativeTime(NOW + 10_000, NOW)).toBe("just now");
  });
});
