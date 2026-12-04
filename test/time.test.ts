import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compactRelativeTime, relativeTime } from "../src/shared/time";

const NOW = 1_800_000_000;

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW * 1000);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("relativeTime", () => {
  it("returns the just-now label for the current and future timestamps", () => {
    expect(relativeTime(NOW)).toBe("just now");
    expect(relativeTime(NOW + 60)).toBe("just now");
  });

  it("formats minutes, hours, days, months, and years", () => {
    expect(relativeTime(NOW - 60)).toBe("1 minute ago");
    expect(relativeTime(NOW - 120)).toBe("2 minutes ago");
    expect(relativeTime(NOW - 3_600)).toBe("1 hour ago");
    expect(relativeTime(NOW - 7_200)).toBe("2 hours ago");
    expect(relativeTime(NOW - 86_400)).toBe("1 day ago");
    expect(relativeTime(NOW - 172_800)).toBe("2 days ago");
    expect(relativeTime(NOW - 2_592_000)).toBe("1 month ago");
    expect(relativeTime(NOW - 5_184_000)).toBe("2 months ago");
    expect(relativeTime(NOW - 31_536_000)).toBe("1 year ago");
    expect(relativeTime(NOW - 63_072_000)).toBe("2 years ago");
  });
});

describe("compactRelativeTime", () => {
  it("returns now for the current and future timestamps", () => {
    expect(compactRelativeTime(NOW)).toBe("now");
    expect(compactRelativeTime(NOW + 60)).toBe("now");
  });

  it("formats compact minutes, hours, days, months, and years", () => {
    expect(compactRelativeTime(NOW - 60)).toBe("1m");
    expect(compactRelativeTime(NOW - 3_600)).toBe("1h");
    expect(compactRelativeTime(NOW - 86_400)).toBe("1d");
    expect(compactRelativeTime(NOW - 2_592_000)).toBe("1mo");
    expect(compactRelativeTime(NOW - 31_536_000)).toBe("1y");
  });
});
