import { defineConfig } from '@playwright/test';

/**
 * Journeys through the built app in the Chrome already on this computer.
 * Run `npm run build` first. Set SPLIT_E2E_PORT when several runs share the computer.
 */
const port = Number(process.env.SPLIT_E2E_PORT ?? 4180);
/** An app that is already running, such as npm run dev. Without it the built app is started. */
const at = process.env.SPLIT_AT;
export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: `test-results/${port}`,
  timeout: 60_000,
  expect: { timeout: 7_000 },
  fullyParallel: true,
  workers: 2, // More would starve a computer with little free memory.
  reporter: 'line',
  use: { baseURL: at ?? `http://127.0.0.1:${port}`, channel: 'chrome', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, trace: 'retain-on-failure' },
  webServer: at ? undefined : { command: `npx tsx scripts/dev.ts --preview --fresh --port ${port}`, url: `http://127.0.0.1:${port}/api/config`, timeout: 60_000, reuseExistingServer: false },
});
