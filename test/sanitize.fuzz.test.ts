import { describe, expect, it } from "vitest";
import { sanitizeHtml } from "../src/shared/sanitize";

const vectors = [
  "<script>alert(1)</script>",
  "<img src=x onerror=alert(1)>",
  '<a href="javascript:alert(1)">click</a>',
  '<a href="data:text/html,<script>alert(1)</script>">click</a>',
  '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  '<svg onload="alert(1)"></svg>',
  '<math><mi xlink:href="javascript:alert(1)">x</mi></math>',
  "<style>body{background:url(javascript:alert(1))}</style>",
  '<object data="javascript:alert(1)"></object>',
  '<embed src="javascript:alert(1)">',
  '<form action="javascript:alert(1)"><input autofocus onfocus="alert(1)"></form>',
  '<p style="background:url(javascript:alert(1))" onclick="alert(1)">text</p>',
  '<a href="//evil.example">protocol relative</a>',
  '<a href="https://example.com" rel="opener" target="_blank">safe</a>',
  "<p>unclosed <b>bold"
];

describe("sanitizeHtml fuzz corpus", () => {
  it("never emits executable markup from known vectors", () => {
    for (const vector of vectors) {
      const output = sanitizeHtml(vector);
      expect(output).not.toMatch(/<script|<style|<iframe|<object|<embed/i);
      expect(output).not.toMatch(/javascript:/i);
      expect(output).not.toMatch(/onerror\s*=|onload\s*=|onclick\s*=/i);
      expect(output).not.toContain("srcdoc");
    }
  });

  it("handles randomized tag and attribute combinations without throwing", () => {
    let state = 0x12345678;
    const random = () => {
      state = (state * 1_664_525 + 1_013_904_223) >>> 0;
      return state / 2 ** 32;
    };
    const tags = [
      "p",
      "b",
      "i",
      "a",
      "pre",
      "code",
      "blockquote",
      "script",
      "svg",
      "iframe",
      "img"
    ];
    const attributes = [
      "",
      ' href="javascript:alert(1)"',
      ' onerror="alert(1)"',
      ' style="background:url(javascript:alert(1))"',
      ' src="data:text/html,x"',
      ' onclick="alert(1)"'
    ];

    for (let index = 0; index < 200; index += 1) {
      const tag = tags[Math.floor(random() * tags.length)] ?? "p";
      const attribute = attributes[Math.floor(random() * attributes.length)] ?? "";
      const payload = `<${tag}${attribute}>text</${tag}>`;
      const output = sanitizeHtml(payload);

      expect(output).not.toMatch(/javascript:/i);
      expect(output).not.toMatch(/onerror\s*=|onload\s*=|onclick\s*=/i);
    }
  });
});
