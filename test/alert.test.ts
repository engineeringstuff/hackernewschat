import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alert } from "../src/shared/alert";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM cursor WHERE name LIKE 'alert:%'").run();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("alert", () => {
  it("throttles repeated webhook alerts per event", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      return new Response("ok");
    });

    const testEnv = { ...env, ALERT_WEBHOOK_URL: "https://alerts.example/hook" };
    await alert(testEnv, "test_event", { value: 1 });
    await alert(testEnv, "test_event", { value: 2 });
    expect(calls).toBe(1);

    await env.DB.prepare(
      "UPDATE cursor SET value = value - 301 WHERE name = 'alert:test_event'"
    ).run();
    await alert(testEnv, "test_event", { value: 3 });
    expect(calls).toBe(2);
  });

  it("sends a Postmark email when email alerts are configured", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: input instanceof Request ? input.url : String(input), init });
      return new Response(JSON.stringify({ ErrorCode: 0, Message: "OK" }), { status: 200 });
    });

    const testEnv = {
      ...env,
      POSTMARK_TOKEN: "postmark-test-token",
      ALERT_EMAIL_TO: "alerts@example.com",
      ALERT_EMAIL_FROM: "from@example.com",
      POSTMARK_MESSAGE_STREAM: "outbound"
    };
    await alert(testEnv, "test_email", { value: 1 });

    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (!call) {
      throw new Error("expected one Postmark request");
    }
    expect(call.url).toBe("https://api.postmarkapp.com/email");
    const headers = new Headers(call.init?.headers);
    expect(headers.get("x-postmark-server-token")).toBe("postmark-test-token");
    const body = JSON.parse(String(call.init?.body)) as {
      From: string;
      To: string;
      Subject: string;
      TextBody: string;
      MessageStream: string;
    };
    expect(body).toMatchObject({
      From: "from@example.com",
      To: "alerts@example.com",
      MessageStream: "outbound"
    });
    expect(body.Subject).toContain("test_email");
    expect(JSON.parse(body.TextBody)).toMatchObject({
      event: "test_email",
      environment: env.ENVIRONMENT,
      value: 1
    });
  });
});
