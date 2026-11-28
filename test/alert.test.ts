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
});
