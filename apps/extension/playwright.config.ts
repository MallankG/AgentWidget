import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.spec.ts",
  // Needs Rust. Run it with: npm run test:e2e:real
  testIgnore: "real-desktop.spec.ts",
  globalSetup: "./e2e/build.ts",
  outputDir: "test-results",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // Each test starts its own browser with its own profile, so they can run side by side.
  fullyParallel: true,
  workers: 3,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  // Traces and screenshots would slow this down and say little about an extension.
  use: { trace: "off", screenshot: "off", video: "off" },
});
