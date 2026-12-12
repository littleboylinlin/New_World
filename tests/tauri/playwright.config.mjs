import { defineConfig } from '@playwright/test'

const suite = { linux: 'webkitgtk.spec.mjs', darwin: 'native-install.spec.mjs', win32: 'webview2.spec.mjs' }[process.platform]

export default defineConfig({
  testDir: '.',
  testMatch: suite,
  outputDir: '../../test-results/tauri',
  workers: 1,
  timeout: 120_000,
  reporter: 'list',
})
