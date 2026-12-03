import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("D1 batch atomicity", () => {
  it("rolls back the whole batch when a statement fails", async () => {
    await env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS _atomicity_test (id INTEGER PRIMARY KEY)"
    ).run();
    await env.DB.prepare("DELETE FROM _atomicity_test").run();

    try {
      await expect(
        env.DB.batch([
          env.DB.prepare("INSERT INTO _atomicity_test (id) VALUES (1)"),
          env.DB.prepare("INSERT INTO _atomicity_test (id) VALUES (1)")
        ])
      ).rejects.toThrow();

      const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM _atomicity_test").first<{
        n: number;
      }>();
      expect(row?.n).toBe(0);
    } finally {
      await env.DB.prepare("DROP TABLE IF EXISTS _atomicity_test").run();
    }
  });
});
