const { defineConfig } = require("@playwright/test");
const path = require("node:path");

const testPort = Number(process.env.BRIDGEX_TEST_PORT || 3000);
const baseURL = `http://localhost:${testPort}`;

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: "**/*.spec.js",
  outputDir: path.join(__dirname, "test-results"),
  fullyParallel: false,
  workers: 1,
  timeout: 90000,
  expect: {
    timeout: 15000
  },
  reporter: "line",
  webServer: {
    command: "node ../backend/server.js",
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    env: { ...process.env, PORT: String(testPort) },
    timeout: 120000
  },
  use: {
    baseURL,
    browserName: "chromium",
    headless: false,
    launchOptions: {
      args: [
        "--use-fake-ui-for-media-stream",
        "--auto-select-desktop-capture-source=Entire screen",
        "--use-fake-device-for-media-stream",
        "--allow-http-screen-capture"
      ]
    }
  }
});
