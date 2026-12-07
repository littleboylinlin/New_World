import { defineConfig } from '@playwright/test'

const suite = process.platform === 'linux' ? 'webkitgtk.spec.mjs'
  : process.env.NEW_WORLD_TAURI_RUN_CDP === '1' ? 'webview2.spec.mjs' : 'native-install.spec.mjs'

export default defineConfig({
  testDir: '.',
  testMatch: suite,
  outputDir: '../../test-results/tauri',
  workers: 1,
  timeout: 120_000,
  reporter: 'list',
})
