import { defineConfig } from 'vitest/config'

// Packages import each other's sources in development, so tests need no build.
const conditions = ['onesight-source']

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    testTimeout: 30_000,
    include: ['packages/*/test/**/*.test.ts', 'tests/**/*.test.ts'],
  },
})
