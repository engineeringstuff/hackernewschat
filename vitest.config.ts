import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("migrations");

  return {
    plugins: [
      cloudflareTest({
        wrangler: {
          configPath: "./wrangler.toml"
        },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            TOKEN_HMAC_SECRET: "test-token-secret",
            PAIRING_HMAC_SECRET: "test-pairing-secret",
            CLICK_HMAC_SECRET: "test-click-secret",
            VAPID_PUBLIC_KEY:
              "BMcE6dkZJd03mnuFcSC_V8gPx1Xo0I8OHQhlQTz8eYu3H_2nPDF1JO2697GA68K36SWQF5VyesMrBhHgcQwtZyE",
            VAPID_PRIVATE_KEY: "AcEDbd5NhDFT0oJR8e06fCTNC07eUcx-EguazzXFFP0",
            VAPID_SUBJECT: "mailto:test@example.com"
          }
        }
      })
    ],
    test: {
      coverage: {
        provider: "v8" as const,
        include: ["src/**/*.ts", "public/sw-policy.js"],
        reporter: ["text", "json-summary"],
        thresholds: {
          statements: 70,
          branches: 60,
          functions: 70,
          lines: 70
        }
      },
      exclude: [...configDefaults.exclude, "test/e2e/**"],
      setupFiles: ["./test/apply-migrations.ts"],
      deps: {
        optimizer: {
          ssr: {
            enabled: true,
            include: ["sanitize-html"]
          }
        }
      }
    }
  };
});
