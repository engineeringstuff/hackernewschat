import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/topics-calibrate.test.ts"],
    environment: "node",
    disableConsoleIntercept: true
  }
});
