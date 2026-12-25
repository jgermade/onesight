import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = dirname(fileURLToPath(import.meta.url))

/** Bundles the scripts that the server runs in a page, to photograph and check components. The checker has its own: it is much larger. */
export async function buildPages(outDir = `${root}/dist`) {
  await Promise.all(['page', 'check-page'].map((name) => build({
    root,
    configFile: false,
    logLevel: 'error',
    resolve: { conditions: ['onesight-inline', 'module', 'browser', 'import', 'default'] },
    build: {
      outDir,
      emptyOutDir: false,
      lib: { entry: `src/${name}.ts`, formats: ['iife'], name: 'onesight', fileName: () => `${name}.js` },
    },
  })))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildPages()
