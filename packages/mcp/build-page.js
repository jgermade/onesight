import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = dirname(fileURLToPath(import.meta.url))

/** Bundles `src/page.ts`, which runs in the browser that takes the screenshots. */
export async function buildPage(outDir = `${root}/dist`) {
  await build({
    root,
    configFile: false,
    logLevel: 'error',
    resolve: { conditions: ['onesight-source', 'module', 'browser', 'import', 'default'] },
    build: {
      outDir,
      emptyOutDir: false,
      lib: { entry: 'src/page.ts', formats: ['iife'], name: 'onesight', fileName: () => 'page.js' },
    },
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildPage()
