import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Packages import each other's sources in development, so tests need no build.
const conditions = ['onesight-source']

/** With `ONESIGHT_CORE=rust`, everything runs on the core and the exporters in Rust. Build it first with `rust/build.sh`. */
const rustCore = fileURLToPath(new URL('rust/wasm/js/index.ts', import.meta.url))
const useRustCore = {
  name: 'rust-core',
  enforce: 'pre' as const,
  resolveId(id: string, importer?: string) {
    const isOwnTest = id === '../src/index.js' && importer?.includes('/packages/core/test/')
    return id === '@onesight/core' || id.startsWith('@onesight/export-') || isOwnTest ? rustCore : undefined
  },
}

export default defineConfig({
  plugins: process.env.ONESIGHT_CORE === 'rust' ? [useRustCore] : [],
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    testTimeout: 30_000,
    include: ['packages/*/test/**/*.test.ts', 'tests/**/*.test.ts'],
  },
})
