import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      // Next.js guards server code with this package; outside Next it's a no-op.
      "server-only": path.resolve(__dirname, "tests/empty.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/global-setup.ts"],
    // A separate database, rebuilt and re-seeded before each run. Never the dev database.
    // LLM_MODEL is a placeholder name: tests never call a real model (there is no key here).
    env: { DATABASE_URL: `file:./${process.env.TEST_DB ?? "test.db"}`, AUTH_SECRET: "test-secret-test-secret-test-secret-123", LLM_MODEL: "test/cheap-model" },
    fileParallelism: false,
  },
});
