import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: process.platform === 'win32' ? 'webview2.spec.mjs' : 'webkitgtk.spec.mjs',
  outputDir: '../../test-results/tauri',
  workers: 1,
  timeout: 120_000,
  reporter: 'list',
})
