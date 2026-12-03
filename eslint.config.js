import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      ".wrangler/**",
      "node_modules/**",
      "playwright-report/**",
      "test-results/**",
      "coverage/**"
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }
      ]
    }
  },
  {
    files: [
      "public/app.js",
      "public/theme-init.js",
      "public/reading-init.js",
      "public/site-notice-init.js",
      "public/home-intro-init.js"
    ],
    languageOptions: {
      globals: globals.browser
    }
  },
  {
    files: ["public/sw.js", "public/sw-policy.js"],
    languageOptions: {
      globals: globals.serviceworker
    }
  },
  {
    files: ["test/**/*.js"],
    languageOptions: {
      globals: globals.browser
    }
  },
  {
    files: [
      "eslint.config.js",
      "playwright.config.ts",
      "vitest.config.ts",
      "scripts/**/*.{js,mjs}",
      "test/e2e/**/*.ts"
    ],
    languageOptions: {
      globals: globals.node
    }
  }
);
