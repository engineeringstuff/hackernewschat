import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchAskStories,
  fetchItem,
  fetchShowStories,
  fetchTopStories,
  fetchTree,
  searchCommentsByDate,
  TreeTooLargeError
} from "../src/shared/hn";
import { fetchText, FetchBudget, HttpError, ResponseTooLargeError } from "../src/shared/http";
import itemFixture from "./fixtures/hn/item.json";
import searchFixture from "./fixtures/hn/search.json";
import topstoriesFixture from "./fixtures/hn/topstories.json";
import treeFixture from "./fixtures/hn/tree.json";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...headers
    }
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchText", () => {
  it("retries 429 and 5xx responses", async () => {
    const responses = [
      new Response("rate limited", { status: 429 }),
      new Response("temporary", { status: 503 }),
      jsonResponse({ ok: true })
    ];
    let calls = 0;

    vi.stubGlobal("fetch", async () => {
      const response = responses[calls];
      calls += 1;
      if (!response) {
        throw new Error("unexpected fetch");
      }
      return response;
    });

    const result = await fetchText("https://example.com", { backoffMs: 0 });
    expect(result?.text).toBe('{"ok":true}');
    expect(calls).toBe(3);
  });

  it("does not retry non-retryable 4xx responses", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      return new Response("forbidden", { status: 403 });
    });

    await expect(fetchText("https://example.com", { backoffMs: 0 })).rejects.toBeInstanceOf(
      HttpError
    );
    expect(calls).toBe(1);
  });

  it("aborts a request that exceeds its timeout", async () => {
    vi.stubGlobal("fetch", (_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    });

    await expect(
      fetchText("https://example.com/slow", { timeoutMs: 10, retries: 0, backoffMs: 1 })
    ).rejects.toThrow();
  });

  it("rejects declared oversized responses without reading them", async () => {
    vi.stubGlobal("fetch", async () =>
      jsonResponse({ tree: true }, 200, { "content-length": "9999999" })
    );

    await expect(
      fetchText("https://example.com", { maxBytes: 100, backoffMs: 0 })
    ).rejects.toBeInstanceOf(ResponseTooLargeError);
  });

  it("rejects chunked oversized bodies without reading them fully", async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(60));
        controller.enqueue(new Uint8Array(60));
        controller.close();
      }
    });

    vi.stubGlobal("fetch", async () => new Response(body, { status: 200 }));

    await expect(
      fetchText("https://example.com", { maxBytes: 100, backoffMs: 0 })
    ).rejects.toBeInstanceOf(ResponseTooLargeError);
  });

  it("rejects oversized bodies when no length is declared", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse({ padded: "x".repeat(200) }));

    await expect(
      fetchText("https://example.com", { maxBytes: 100, backoffMs: 0 })
    ).rejects.toBeInstanceOf(ResponseTooLargeError);
  });
});

describe("FetchBudget", () => {
  it("tracks the remaining budget", () => {
    const budget = new FetchBudget(2);
    expect(budget.tryConsume()).toBe(true);
    expect(budget.tryConsume()).toBe(true);
    expect(budget.tryConsume()).toBe(false);
    expect(budget.remaining).toBe(0);
  });
});

describe("hn adapters", () => {
  it("fetches and validates an item", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse(itemFixture));

    await expect(fetchItem(env, 42)).resolves.toMatchObject({ id: 42, title: "Example" });
  });

  it("returns null for missing items", async () => {
    vi.stubGlobal("fetch", async () => new Response("null", { status: 200 }));

    await expect(fetchItem(env, 42)).resolves.toBeNull();
  });

  it("validates list responses", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse(topstoriesFixture));
    await expect(fetchTopStories(env)).resolves.toEqual([1, 2, 3]);

    vi.stubGlobal("fetch", async () => jsonResponse({ nope: true }));
    await expect(fetchTopStories(env)).rejects.toThrow("invalid_topstories_response");
  });

  it("validates Ask and Show list responses", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("askstories.json")) {
        return jsonResponse([4, 5]);
      }
      if (url.includes("showstories.json")) {
        return jsonResponse([6]);
      }
      return new Response("not found", { status: 404 });
    });

    await expect(fetchAskStories(env)).resolves.toEqual([4, 5]);
    await expect(fetchShowStories(env)).resolves.toEqual([6]);
  });

  it("normalizes missing tree children", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse(treeFixture));

    await expect(fetchTree(env, 1)).resolves.toMatchObject({ id: 1, children: [] });
  });

  it("maps oversized trees to TreeTooLargeError", async () => {
    vi.stubGlobal("fetch", async () =>
      jsonResponse({ id: 1 }, 200, { "content-length": "9999999" })
    );

    await expect(fetchTree(env, 1)).rejects.toBeInstanceOf(TreeTooLargeError);
  });

  it("parses comment search results and only requests text when needed", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return jsonResponse(searchFixture);
    });

    const result = await searchCommentsByDate(env, { since: 0, until: 10 });
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]?.objectID).toBe("1");
    expect(urls[0]).not.toContain("comment_text");

    await searchCommentsByDate(env, { since: 0, until: 10, includeCommentText: true });
    expect(urls[1]).toContain("comment_text");
  });
});
