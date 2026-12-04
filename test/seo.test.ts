import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  renderLlmsTxt,
  renderRobots,
  renderSitemap,
  ROBOTS_DISALLOW,
  SITEMAP_PATHS,
  webApplicationJsonLd,
  webPageJsonLd,
  websiteJsonLd
} from "../src/shared/seo";
import { CONTACT_EMAIL, INDEXNOW_KEY, INDEXNOW_KEY_PATH } from "../src/shared/site";
import { renderPrivacyPage } from "../src/worker/legal";
import { renderAboutPage, renderListPage } from "../src/worker/render";

const SITE_ORIGIN = "https://hackandchat.com";

describe("robots.txt", () => {
  it("disallows private paths and points at the sitemap", () => {
    const robots = renderRobots(SITE_ORIGIN);

    expect(robots).toContain("User-agent: *");
    for (const path of ROBOTS_DISALLOW) {
      expect(robots).toContain(`Disallow: ${path}`);
    }
    expect(robots).toContain("Allow: /");
    expect(robots).toContain(`Sitemap: ${SITE_ORIGIN}/sitemap.xml`);
  });

  it("is served by the worker as plain text", async () => {
    const response = await SELF.fetch("https://example.com/robots.txt");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toContain("Sitemap: https://example.com/sitemap.xml");
  });
});

describe("sitemap.xml", () => {
  it("lists only indexable routes", () => {
    const sitemap = renderSitemap(SITE_ORIGIN);

    for (const path of SITEMAP_PATHS) {
      expect(sitemap).toContain(`<loc>${new URL(path, SITE_ORIGIN).toString()}</loc>`);
    }
    expect(sitemap).not.toContain("/item");
    expect(sitemap).not.toContain("/notifications");
    expect(sitemap).not.toContain("/settings");
    expect(sitemap).not.toContain(`<loc>${SITE_ORIGIN}/news</loc>`);
    expect(SITEMAP_PATHS).toEqual([
      "/",
      "/newest",
      "/ask",
      "/show",
      "/about",
      "/privacy",
      "/terms",
      "/security",
      "/dmca"
    ]);
  });

  it("is served by the worker as XML", async () => {
    const response = await SELF.fetch("https://example.com/sitemap.xml");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/xml");
    const body = await response.text();
    expect(body).toContain("<urlset");
    expect(body).toContain("<loc>https://example.com/</loc>");
  });
});

describe("IndexNow", () => {
  it("serves the key file at the root", async () => {
    const response = await SELF.fetch(`https://example.com${INDEXNOW_KEY_PATH}`);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(response.headers.get("cache-control")).toContain("public");
    expect(await response.text()).toBe(INDEXNOW_KEY);
  });

  it("does not serve the key at an unrelated path", async () => {
    const response = await SELF.fetch("https://example.com/indexnow.txt");

    expect(response.status).toBe(404);
  });
});

describe("llms.txt", () => {
  it("summarizes the service and links to public pages", () => {
    const text = renderLlmsTxt(SITE_ORIGIN);

    expect(text).toContain("# Hack and Chat");
    expect(text).toContain("free, unofficial Hacker News companion");
    expect(text).toContain(`[About](${SITE_ORIGIN}/about)`);
    expect(text).toContain("never posts, votes, or submits");
    expect(text).toContain(`[Newest stories](${SITE_ORIGIN}/newest)`);
    expect(text).toContain(`[Ask HN](${SITE_ORIGIN}/ask)`);
    expect(text).toContain(`[Show HN](${SITE_ORIGIN}/show)`);
    expect(text).toContain(CONTACT_EMAIL);
  });

  it("is served by the worker as plain text", async () => {
    const response = await SELF.fetch("https://example.com/llms.txt");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toContain("# Hack and Chat");
  });
});

describe("structured data", () => {
  it("describes the site and organization on the home page", () => {
    const data = websiteJsonLd(SITE_ORIGIN) as { "@graph": { "@type": string }[] };

    expect(data["@graph"].map((node) => node["@type"])).toEqual(["WebSite", "Organization"]);

    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
      siteOrigin: SITE_ORIGIN,
      snapshot: { generatedAt: 1, items: [] }
    });
    expect(html).toContain('<script type="application/ld+json">');
    expect(html).toContain('"@type":"WebSite"');
    expect(html).toContain('"@type":"Organization"');
  });

  it("describes the app on the about page", () => {
    expect(webApplicationJsonLd(SITE_ORIGIN)["@type"]).toBe("WebApplication");
    expect(renderAboutPage(SITE_ORIGIN)).toContain('"@type":"WebApplication"');
  });

  it("describes legal pages", () => {
    expect(webPageJsonLd(SITE_ORIGIN, "/privacy", "Privacy", "Privacy policy")["@type"]).toBe(
      "WebPage"
    );
    expect(renderPrivacyPage(SITE_ORIGIN)).toContain('"@type":"WebPage"');
  });
});

describe("unfurl contract", () => {
  it("emits the tags Discord and Slack need on public pages", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
      siteOrigin: SITE_ORIGIN,
      snapshot: { generatedAt: 1, items: [] }
    });

    for (const tag of [
      '<meta property="og:title" content="Hacker News replies by Web Push" />',
      '<meta property="og:description"',
      '<meta property="og:type" content="website" />',
      '<meta property="og:url" content="https://hackandchat.com/" />',
      '<meta property="og:image" content="https://hackandchat.com/og-image-v3.png" />',
      '<meta name="twitter:card" content="summary_large_image" />'
    ]) {
      expect(html).toContain(tag);
    }
  });
});
