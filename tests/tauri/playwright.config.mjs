import { defineConfig } from '@playwright/test'

const suite = { win32: 'webview2', darwin: 'wkwebview', linux: 'webkitgtk' }[process.platform]

export default defineConfig({
  testDir: '.',
  testMatch: `${suite}.spec.mjs`,
  outputDir: '../../test-results/tauri',
  workers: 1,
  timeout: 120_000,
  reporter: 'list',
})
