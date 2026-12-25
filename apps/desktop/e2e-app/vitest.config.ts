import { defineConfig } from "vitest/config";

// The real app, driven like a user would. Linux only: needs Xvfb, openbox, picom, xdotool,
// ImageMagick, dbus-daemon, WebKitWebDriver and tauri-driver.
// Build the app first (npm run tauri:build -- --no-bundle), or set AW_APP to its binary.
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["*.test.ts"],
    globalSetup: ["lib/display.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // One screen, one mouse, one keyboard.
    fileParallelism: false,
    retry: 0,
  },
});
