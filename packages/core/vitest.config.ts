import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: { globals: true, globalSetup: './test/globalSetup.ts' },
    // silence CJS deprecation warning
  build: { target: 'esnext' }
})