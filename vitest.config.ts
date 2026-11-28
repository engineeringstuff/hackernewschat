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
            CLICK_HMAC_SECRET: "test-click-secret"
          }
        }
      })
    ],
    test: {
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
