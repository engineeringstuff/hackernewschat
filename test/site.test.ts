import { describe, expect, it } from "vitest";
import { absoluteUrl } from "../src/shared/site";

describe("absoluteUrl", () => {
  it("joins an origin and a root-relative path", () => {
    expect(absoluteUrl("https://hackandchat.com", "/item?id=1")).toBe(
      "https://hackandchat.com/item?id=1"
    );
  });

  it("normalizes a trailing slash on the origin", () => {
    expect(absoluteUrl("https://hackandchat.com/", "/news")).toBe("https://hackandchat.com/news");
  });

  it("adds a missing leading slash", () => {
    expect(absoluteUrl("https://hackandchat.com", "about")).toBe("https://hackandchat.com/about");
  });

  it("returns the origin for an empty path", () => {
    expect(absoluteUrl("https://hackandchat.com", "")).toBe("https://hackandchat.com");
  });

  it("keeps an absolute URL on the configured origin", () => {
    expect(absoluteUrl("https://hackandchat.com", "https://hackandchat.com/news")).toBe(
      "https://hackandchat.com/news"
    );
  });

  it("does not let an absolute URL escape the configured origin", () => {
    expect(absoluteUrl("https://hackandchat.com", "https://example.com/item?id=1")).toBe(
      "https://hackandchat.com"
    );
  });

  it("rejects protocol-relative and non-http paths", () => {
    expect(absoluteUrl("https://hackandchat.com", "//example.com/x")).toBe(
      "https://hackandchat.com"
    );
    expect(absoluteUrl("https://hackandchat.com", "javascript:alert(1)")).toBe(
      "https://hackandchat.com"
    );
  });
});
