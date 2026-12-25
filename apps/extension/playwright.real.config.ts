import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

/** The extension with the real helper and the real core, both built from this repo. Needs cargo. */
export default defineConfig(base, {
  testMatch: "real-desktop.spec.ts",
  testIgnore: [],
  globalSetup: "./e2e/build-real.ts",
  outputDir: "test-results-real",
});
