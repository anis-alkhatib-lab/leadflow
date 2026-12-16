import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  timeout: 60000,
  expect: { timeout: 15000 },
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.LEADFLOW_E2E_URL ?? "http://127.0.0.1:3000",
    actionTimeout: 12000,
    trace: "retain-on-failure",
  },
});
