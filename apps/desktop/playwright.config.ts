import { defineConfig, devices } from "@playwright/test";

const PORT = 4173;
// Tests run on the real build, served with the same content policy the app uses.
const OUT = "node_modules/.cache/e2e";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env["CI"],
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${PORT}`, trace: "off", ...devices["Desktop Chrome"], viewport: { width: 420, height: 640 } },
  projects: [{ name: "chromium" }],
  webServer: {
    command: `vite build --outDir ${OUT} --logLevel warn && vite preview --outDir ${OUT} --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/index.html`,
    reuseExistingServer: false,
    // Vite locks the project while serving. A hard kill leaves the lock behind for the next run.
    gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
  },
});
