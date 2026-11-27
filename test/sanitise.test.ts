import { describe, expect, it } from "vitest";
import { plainTextFromHtml, sanitiseHtml, truncateText } from "../src/shared/sanitise";

describe("sanitiseHtml", () => {
  it("keeps the allowed tag subset", () => {
    expect(sanitiseHtml("<p>Hello <b>world</b></p>")).toBe("<p>Hello <b>world</b></p>");
  });

  it("strips attributes outside the allowlist", () => {
    expect(sanitiseHtml('<p onclick="alert(1)" class="note" style="color:red">Hi</p>')).toBe(
      "<p>Hi</p>"
    );
  });

  it("rejects javascript URLs", () => {
    const result = sanitiseHtml('<a href="javascript:alert(1)">click</a>');
    expect(result).not.toContain("javascript:");
  });

  it("forces rel on links and strips target", () => {
    const result = sanitiseHtml('<a href="https://example.com" target="_blank" rel="opener">x</a>');

    expect(result).toContain('href="https://example.com"');
    expect(result).toContain('rel="nofollow noreferrer"');
    expect(result).not.toContain("target=");
    expect(result).not.toContain("opener");
  });

  it("rejects protocol-relative URLs", () => {
    const result = sanitiseHtml('<a href="//evil.example/x">x</a>');
    expect(result).not.toContain("//evil.example");
  });

  it("removes script and style contents", () => {
    expect(sanitiseHtml("<script>alert(1)</script><p>ok</p>")).toBe("<p>ok</p>");
    expect(sanitiseHtml("<style>p{color:red}</style><p>ok</p>")).toBe("<p>ok</p>");
  });
});

describe("plainTextFromHtml", () => {
  it("strips tags and decodes entities", () => {
    expect(plainTextFromHtml("<p>Hello <b>world</b> &amp; friends</p>")).toBe(
      "Hello world & friends"
    );
  });
});

describe("truncateText", () => {
  it("adds an ellipsis when over the limit", () => {
    expect(truncateText("abcdef", 5)).toBe("abcd…");
  });

  it("returns short values unchanged", () => {
    expect(truncateText("abc", 5)).toBe("abc");
  });
});
