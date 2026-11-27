import { describe, expect, it } from "vitest";
import { renderListPage } from "../src/worker/render";

describe("renderListPage", () => {
  it("renders external links with noreferrer and rejects unsafe URLs", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
      snapshot: {
        generatedAt: 1,
        items: [
          {
            id: 1,
            title: "Example",
            url: "https://example.com/story",
            score: 10,
            by: "pg",
            descendants: 2
          },
          {
            id: 2,
            title: "Unsafe",
            url: "javascript:alert(1)",
            score: 0,
            by: "x",
            descendants: 0
          }
        ]
      }
    });

    expect(html).toMatch(/href="https:\/\/example\.com\/story"\s+rel="noreferrer"/);
    expect(html).toContain('href="/item?id=2"');
    expect(html).not.toContain("javascript:");
    expect(html).toContain("Example");
    expect(html).toContain('<ol class="story-list"');
  });

  it("escapes story titles", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
      snapshot: {
        generatedAt: 1,
        items: [
          {
            id: 1,
            title: "<script>alert(1)</script>"
          }
        ]
      }
    });

    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });
});
