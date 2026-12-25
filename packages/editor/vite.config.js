import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { jq79 } from 'jq79/vite'
import { defineConfig } from 'vite'

const pathOf = (path) => fileURLToPath(new URL(path, import.meta.url))

/** With `ONESIGHT_EDITOR=jq79`, the pages and what they keep are the ones in jq79. */
const useJq79 = {
  name: 'jq79-pages',
  enforce: 'pre',
  transformIndexHtml: { order: 'pre', handler: (html) => html.replace(/\/src\/(home|main)\.ts/, '/src/$1.jq79.ts') },
  resolveId: (source) => (source === './state' ? pathOf('src/state.jq79.ts') : undefined),
}

export default defineConfig({
  root: pathOf('.'),
  // The server does not let the page make functions from text.
  plugins: process.env.ONESIGHT_EDITOR === 'jq79' ? [useJq79, jq79({ safeEval: true })] : [vue()],
  resolve: { conditions: ['onesight-source', 'module', 'browser', 'import', 'default'] },
  build: { emptyOutDir: true, rolldownOptions: { input: ['index.html', 'home.html'].map(pathOf) } },
})
