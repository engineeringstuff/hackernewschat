import { describe, expect, it } from "vitest";
import { sanitiseHtml } from "../src/shared/sanitise";

describe("sanitiseHtml benchmark", () => {
  it("sanitises a 2,000-comment corpus", () => {
    const comments = Array.from(
      { length: 2_000 },
      (_, index) =>
        `<p>Comment ${index} with <a href="https://example.com/${index}">a link</a>, <code>code</code>, and <b>bold</b>.</p>`
    );

    const started = performance.now();
    const output = comments.map((comment) => sanitiseHtml(comment));
    const elapsed = performance.now() - started;

    expect(output).toHaveLength(2_000);
    expect(output[0]).toContain("Comment 0");
    expect(elapsed).toBeLessThan(2_000);
    console.log(`sanitise 2000 comments: ${elapsed.toFixed(1)}ms`);
  });
});
