import { Buffer } from "node:buffer";
import { generateKeyPairSync } from "node:crypto";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { configDefaults, defineConfig } from "vitest/config";

function createVapidTestKeys(): { publicKey: string; privateKey: string } {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = privateKey.export({ format: "jwk" });
  if (!jwk.x || !jwk.y || !jwk.d) {
    throw new Error("Failed to generate a VAPID test key pair.");
  }
  const publicKey = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x, "base64url"),
    Buffer.from(jwk.y, "base64url")
  ]).toString("base64url");
  return { publicKey, privateKey: jwk.d };
}

export default defineConfig(async () => {
  const migrations = await readD1Migrations("migrations");
  const vapidTestKeys = createVapidTestKeys();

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
            TYPESAFE_API_KEY: "test-key",
            VAPID_PUBLIC_KEY: vapidTestKeys.publicKey,
            VAPID_PRIVATE_KEY: vapidTestKeys.privateKey,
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
