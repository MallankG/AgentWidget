import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["lib/build.ts"],
    include: ["tests/**/*.test.ts"],
    testTimeout: 150_000,
    hookTimeout: 600_000,
    // Each test starts a real CLI. More at once makes them slow, not faster.
    maxWorkers: 2,
    retry: 0,
  },
});
