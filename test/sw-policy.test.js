import { describe, expect, it } from "vitest";
import {
  cleanNotificationTarget,
  isCacheable,
  isNavigationRequest,
  isPublicRequest,
  normalizePathname,
  notificationClickData,
  pickNotificationClient,
  pushActions,
  readPushPayload
} from "../public/sw-policy.js";

describe("service worker cache policy", () => {
  it("decodes pathnames before checking privacy", () => {
    expect(normalizePathname("/%6Eotifications")).toBe("/notifications");
    expect(isPublicRequest("/%6Eotifications")).toBe(false);
    expect(isPublicRequest("/%61pi/health")).toBe(false);
    expect(isPublicRequest("/%61pi/story/1/meta")).toBe(false);
  });

  it("allows only explicit public paths", () => {
    expect(isPublicRequest("/")).toBe(true);
    expect(isPublicRequest("/news")).toBe(true);
    expect(isPublicRequest("/ask")).toBe(true);
    expect(isPublicRequest("/show")).toBe(true);
    expect(isPublicRequest("/waitlist")).toBe(false);
    expect(isPublicRequest("/item")).toBe(true);
    expect(isPublicRequest("/notifications")).toBe(false);
    expect(isPublicRequest("/api/unread")).toBe(false);
    expect(isPublicRequest("/api/story/1/comments")).toBe(false);
  });

  it("refuses to cache private or no-store responses", () => {
    expect(isCacheable(new Response("ok", { headers: { "cache-control": "no-store" } }))).toBe(
      false
    );
    expect(isCacheable(new Response("ok", { headers: { "cache-control": "private" } }))).toBe(
      false
    );
    expect(isCacheable(new Response("ok", { headers: { "set-cookie": "a=b" } }))).toBe(false);
    expect(
      isCacheable(new Response("ok", { headers: { "cache-control": "public, max-age=30" } }))
    ).toBe(true);
  });

  it("only serves the offline page for navigations", () => {
    expect(isNavigationRequest({ mode: "navigate", destination: "document" })).toBe(true);
    expect(isNavigationRequest({ mode: "cors", destination: "" })).toBe(false);
    expect(isNavigationRequest({ mode: "same-origin", destination: "script" })).toBe(false);
  });

  it("keeps notification click targets same-origin and strips signed attribution", () => {
    const origin = "https://example.com";
    expect(
      cleanNotificationTarget(
        "https://example.com/item?id=1&ref=push&sub=2&sig=abc&exp=3&comment=4#comment-1",
        origin
      )
    ).toBe("/item?id=1#comment-1");
    expect(cleanNotificationTarget("https://evil.example/item?id=1", origin)).toBe(
      "/notifications"
    );
    expect(cleanNotificationTarget("javascript:alert(1)", origin)).toBe("/notifications");
    expect(cleanNotificationTarget("/notifications?ref=push&sub=2&comment=4", origin)).toBe(
      "/notifications"
    );
  });

  it("labels the notification action for topic digests", () => {
    expect(pushActions({ kind: "topic" })).toEqual([{ action: "open", title: "Open digest" }]);
    expect(pushActions({ kind: "reply" })).toEqual([{ action: "open", title: "Open reply" }]);
    expect(pushActions({})).toEqual([{ action: "open", title: "Open reply" }]);
  });

  it("parses push payloads defensively", () => {
    expect(readPushPayload({ data: { json: () => ({ title: "Reply" }) } })).toEqual({
      title: "Reply"
    });
    expect(readPushPayload({})).toEqual({});
    expect(
      readPushPayload({
        data: {
          json: () => {
            throw new Error("bad payload");
          }
        }
      })
    ).toEqual({});
  });
});

it("extracts attributed click data and a clean target", () => {
  const origin = "https://example.com";
  expect(
    notificationClickData(
      "https://example.com/item?id=42&ref=push&sub=7&sig=abc&exp=99&comment=5#comment-5",
      origin
    )
  ).toEqual({
    target: "/item?id=42#comment-5",
    click: {
      subscriptionId: 7,
      expiresAt: 99,
      signature: "abc",
      storyId: 42,
      commentId: 5
    }
  });
  expect(notificationClickData("https://example.com/item?id=42", origin)).toEqual({
    target: "/item?id=42",
    click: null
  });
});

it("extracts attributed topic digest click data", () => {
  const origin = "https://example.com";
  expect(
    notificationClickData(
      "https://example.com/notifications?filter=topics&ref=push&sub=7&sig=abc&exp=99&digest=55#digest-55",
      origin
    )
  ).toEqual({
    target: "/notifications?filter=topics#digest-55",
    click: {
      subscriptionId: 7,
      expiresAt: 99,
      signature: "abc",
      storyId: 0,
      commentId: 55,
      digestId: 55
    }
  });
});

it("prefers the exact matching story tab", () => {
  const clients = [
    { url: "https://example.com/item?id=10" },
    { url: "https://example.com/item?id=1#comment-2" },
    { url: "https://example.com/news" }
  ];
  expect(pickNotificationClient(clients, "/item?id=1#comment-2", "https://example.com")).toBe(
    clients[1]
  );
  expect(pickNotificationClient(clients, "/notifications", "https://example.com")).toBe(clients[0]);
});
