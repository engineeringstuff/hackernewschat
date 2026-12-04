import {
  env,
  SELF,
  createExecutionContext,
  createScheduledController,
  runInDurableObject,
  waitOnExecutionContext
} from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RENDER_VERSION } from "../src/shared/version";
import worker from "../src/worker";
import { createApp } from "../src/worker/app";
import { redirectForHost } from "../src/worker/redirects";

function stubCommentTree(): void {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        JSON.stringify({
          id: 9001,
          type: "story",
          children: [
            {
              id: 9002,
              type: "comment",
              parent_id: 9001,
              story_id: 9001,
              created_at_i: 1,
              author: "alice",
              text: "<p>hi</p>",
              children: []
            }
          ]
        }),
        { headers: { "content-type": "application/json" } }
      )
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("worker", () => {
  it("serves the health endpoint", async () => {
    const response = await SELF.fetch("https://example.com/api/health");
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      ok: boolean;
      environment: string;
      renderVersion: string;
      push: { configured: boolean; keyPairValid: boolean };
      buildSha: string | null;
    };

    expect(body.ok).toBe(true);
    expect(body.environment).toBe("development");
    expect(body.renderVersion).toBe(RENDER_VERSION);
    expect(body.push.configured).toBe(true);
    expect(body.push.keyPairValid).toBe(true);
    expect(body.buildSha).toBeNull();
  });

  it("returns 410 for the retired waitlist page and API", async () => {
    const page = await SELF.fetch("https://example.com/waitlist");
    expect(page.status).toBe(410);
    expect(await page.text()).toContain("Waitlist closed");

    const api = await SELF.fetch("https://example.com/api/waitlist", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "closed@example.com" })
    });
    expect(api.status).toBe(410);
    await expect(api.json()).resolves.toEqual({ error: "waitlist_closed" });
  });

  it("redirects www to the apex domain", async () => {
    const response = await SELF.fetch("https://www.hackandchat.com/news?x=1", {
      redirect: "manual"
    });
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe("https://hackandchat.com/news?x=1");
  });

  it("redirects a configured host and preserves path/query", () => {
    const response = redirectForHost(
      new URL("https://legacy.example.com/news?p=2"),
      "https://hackandchat.com"
    );
    expect(response?.status).toBe(301);
    expect(response?.headers.get("location")).toBe("https://hackandchat.com/news?p=2");
    expect(redirectForHost(new URL("https://hackandchat.com/news"))).toBeNull();
  });

  it("sets staging-wide and production route-level noindex correctly", async () => {
    const app = createApp();
    const ctx = createExecutionContext();
    const staging = await app.fetch(
      new Request("https://example.com/__staging-header-test"),
      { ...env, ENVIRONMENT: "staging" } as typeof env,
      ctx
    );
    const production = await app.fetch(
      new Request("https://example.com/__production-header-test"),
      { ...env, ENVIRONMENT: "production" } as typeof env,
      ctx
    );

    expect(staging.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(production.headers.get("X-Robots-Tag")).toBeNull();

    const privateProduction = await app.fetch(
      new Request("https://example.com/notifications"),
      { ...env, ENVIRONMENT: "production" } as typeof env,
      ctx
    );
    expect(privateProduction.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  });

  it("skips scheduled work when REDIRECT_TO is set", async () => {
    const stub = env.TICKER.get(env.TICKER.idFromName("global"));
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.deleteAlarm();
    });

    const ctx = createExecutionContext();
    const controller = createScheduledController({ cron: "* * * * *" });
    await worker.scheduled(
      controller,
      {
        ...env,
        REDIRECT_TO: "https://hackandchat.com"
      } as typeof env,
      ctx
    );
    await waitOnExecutionContext(ctx);

    const status = await stub.fetch("https://ticker.internal/status");
    const payload = (await status.json()) as { alarm: number | null };
    expect(payload.alarm).toBeNull();
  });

  it("redirects reply requests to Hacker News", async () => {
    const response = await SELF.fetch("https://example.com/reply?id=123", {
      redirect: "manual"
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://news.ycombinator.com/reply?id=123");
  });

  it("returns JSON 404s for unknown API routes", async () => {
    const response = await SELF.fetch("https://example.com/api/missing");
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "not_found" });
  });

  it("sets baseline security headers", async () => {
    const response = await SELF.fetch("https://example.com/");

    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("allows the Turnstile widget on claim pages", async () => {
    for (const path of ["/claim", "/pair", "/recover"]) {
      const response = await SELF.fetch(`https://example.com${path}`);
      const policy = response.headers.get("content-security-policy") ?? "";
      expect(policy).toContain("https://challenges.cloudflare.com");
      expect(policy).toContain("frame-src https://challenges.cloudflare.com");
    }

    const home = await SELF.fetch("https://example.com/");
    expect(home.headers.get("content-security-policy")).not.toContain(
      "https://challenges.cloudflare.com"
    );
  });

  it("marks item pages noindex", async () => {
    const response = await SELF.fetch("https://example.com/item");
    expect(response.status).toBe(404);
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("bounds list pages before opening a cache entry", async () => {
    const outOfRange = await SELF.fetch("https://example.com/news?p=18");
    expect(outOfRange.status).toBe(404);

    const hugePage = await SELF.fetch("https://example.com/news?p=9007199254740991");
    expect(hugePage.status).toBe(404);
  });

  it("does not cache the unavailable list page", async () => {
    const response = await SELF.fetch("https://example.com/newest?p=2");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("serves the Ask and Show list pages", async () => {
    const expected = { "/ask": "Ask HN", "/show": "Show HN" };

    for (const [path, heading] of Object.entries(expected)) {
      const response = await SELF.fetch(`https://example.com${path}`);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain(`<h1 class="sr-only">${heading}</h1>`);
    }
  });

  it("marks the comments API noindex", async () => {
    stubCommentTree();
    const response = await SELF.fetch("https://example.com/api/story/9001/comments");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("serves live metadata without advertising it as public-cacheable", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(JSON.stringify({ id: 1, type: "story", descendants: 2 }), {
          headers: { "content-type": "application/json" }
        })
    );
    const response = await SELF.fetch("https://example.com/api/story/1/meta");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("accepts bucketed live metrics and rejects invalid payloads", async () => {
    const accepted = await SELF.fetch("https://example.com/api/live/metrics", {
      method: "POST",
      headers: {
        origin: "https://example.com",
        "content-type": "application/json",
        "x-live-metrics": "1"
      },
      body: JSON.stringify({
        events: [
          { event: "meta_poll", bucket: "lt100", count: 1 },
          { event: "new_comment_age", bucket: "lt3000", count: 2 },
          { event: "not_an_event", bucket: "lt100", count: 1 }
        ]
      })
    });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ ok: true, accepted: 2 });
    const rows = await env.DB.prepare(
      "SELECT event, bucket, count FROM live_metrics ORDER BY event"
    ).all<{ event: string; bucket: string; count: number }>();
    expect(rows.results).toEqual([
      { event: "meta_poll", bucket: "lt100", count: 1 },
      { event: "new_comment_age", bucket: "lt3000", count: 2 }
    ]);

    const missingOrigin = await SELF.fetch("https://example.com/api/live/metrics", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: [] })
    });
    expect(missingOrigin.status).toBe(403);

    const invalid = await SELF.fetch("https://example.com/api/live/metrics", {
      method: "POST",
      headers: {
        origin: "https://example.com",
        "content-type": "application/json",
        "x-live-metrics": "1"
      },
      body: JSON.stringify({ events: "nope" })
    });
    expect(invalid.status).toBe(400);

    const wrongOrigin = await SELF.fetch("https://example.com/api/live/metrics", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ events: [] })
    });
    expect(wrongOrigin.status).toBe(403);
  });

  it("rejects write requests without a matching Origin", async () => {
    const response = await SELF.fetch("https://example.com/api/claim", {
      method: "POST",
      body: JSON.stringify({ username: "pg" })
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "csrf_origin_mismatch" });
  });

  it("allows same-origin form posts with an opaque Origin", async () => {
    const response = await SELF.fetch("https://example.com/watch/remove", {
      method: "POST",
      headers: {
        origin: "null",
        "sec-fetch-site": "same-origin",
        "content-type": "application/x-www-form-urlencoded"
      },
      body: "storyId=1",
      redirect: "manual"
    });

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/claim");

    const crossSite = await SELF.fetch("https://example.com/watch/remove", {
      method: "POST",
      headers: {
        origin: "null",
        "sec-fetch-site": "cross-site",
        "content-type": "application/x-www-form-urlencoded"
      },
      body: "storyId=1",
      redirect: "manual"
    });

    expect(crossSite.status).toBe(403);
    await expect(crossSite.json()).resolves.toEqual({ error: "csrf_origin_mismatch" });
  });

  it("serves the about, privacy, terms, security, and DMCA pages", async () => {
    const expected = {
      "/about": "How linking works",
      "/privacy": "Privacy policy",
      "/terms": "Terms of use",
      "/security": "security@hackandchat.com",
      "/dmca": "DMCA Designated Agent"
    };

    for (const [path, marker] of Object.entries(expected)) {
      const response = await SELF.fetch(`https://example.com${path}`);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain(marker);
    }

    const privacy = await SELF.fetch("https://example.com/privacy");
    const privacyHtml = await privacy.text();
    expect(privacyHtml).toContain("hello@hackandchat.com");
    expect(privacyHtml).toContain("Mirrexa US LLC");

    const terms = await SELF.fetch("https://example.com/terms");
    const termsHtml = await terms.text();
    expect(termsHtml).toContain("Mirrexa US LLC");
    expect(termsHtml).toContain("State of Delaware");

    const dmca = await SELF.fetch("https://example.com/dmca");
    expect(await dmca.text()).toContain("Mirrexa US LLC");
  });

  it("rejects oversized page POST bodies", async () => {
    const response = await SELF.fetch("https://example.com/notifications/read-all", {
      method: "POST",
      headers: {
        origin: "https://example.com",
        "content-type": "text/plain"
      },
      body: "x".repeat(70 * 1024)
    });

    expect(response.status).toBe(413);
  });

  it("rate limits the comments API per IP", async () => {
    stubCommentTree();
    const ip = "203.0.113.250";
    let last: Response | null = null;

    for (let index = 0; index < 31; index += 1) {
      last = await SELF.fetch("https://example.com/api/story/9002/comments", {
        headers: {
          "cf-connecting-ip": ip
        }
      });
    }

    expect(last?.status).toBe(429);
    expect(last?.headers.get("retry-after")).toBeTruthy();
    expect(last?.headers.get("x-ratelimit-remaining")).toBe("0");
  });

  it("accepts writes with a matching Origin and validates the body", async () => {
    const response = await SELF.fetch("https://example.com/api/claim", {
      method: "POST",
      headers: {
        origin: "https://example.com",
        "content-type": "application/json"
      },
      body: JSON.stringify({})
    });

    expect(response.status).toBe(400);
  });
});
