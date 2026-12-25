import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { jq79 } from 'jq79/vite'
import { defineConfig } from 'vite'

/** With `ONESIGHT_EDITOR=jq79`, what is already in jq79 takes the place of what is in Vue. */
const useJq79 = {
  name: 'jq79-pages',
  transformIndexHtml: { order: 'pre', handler: (html) => html.replace('/src/home.ts', '/src/home.jq79.ts') },
}

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  // The server does not let the page make functions from text.
  plugins: [vue(), ...(process.env.ONESIGHT_EDITOR === 'jq79' ? [useJq79, jq79({ safeEval: true })] : [])],
  resolve: { conditions: ['onesight-source', 'module', 'browser', 'import', 'default'] },
  build: { emptyOutDir: true, rolldownOptions: { input: ['index.html', 'home.html'].map((name) => fileURLToPath(new URL(name, import.meta.url))) } },
})
