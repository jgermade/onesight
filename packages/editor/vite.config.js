import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { jq79 } from 'jq79/vite'
import { defineConfig } from 'vite'

const pathOf = (path) => fileURLToPath(new URL(path, import.meta.url))

/** With `ONESIGHT_EDITOR=jq79`, what is already in jq79 takes the place of what is in Vue. */
const useJq79 = {
  name: 'jq79-pages',
  enforce: 'pre',
  transformIndexHtml: { order: 'pre', handler: (html) => html.replace('/src/home.ts', '/src/home.jq79.ts') },
  // The panels, in the page that is still in Vue.
  resolveId(source, importer) {
    const name = /^\.\/(\w+)\.vue$/.exec(source)?.[1]
    if (name && importer?.split('?')[0].endsWith('/src/App.vue') && name !== 'AppIcon' && existsSync(pathOf(`src/${name}.html`))) return `\0in-vue:${name}`
  },
  load(id) {
    const name = /^\0in-vue:(\w+)$/.exec(id)?.[1]
    if (name) return `import { inVue } from ${JSON.stringify(pathOf('src/bridge.ts'))}\nimport ${name} from ${JSON.stringify(pathOf(`src/${name}.html`))}\nexport default inVue('${name}', ${name})`
  },
}

export default defineConfig({
  root: pathOf('.'),
  // The server does not let the page make functions from text.
  plugins: [vue(), ...(process.env.ONESIGHT_EDITOR === 'jq79' ? [useJq79, jq79({ safeEval: true })] : [])],
  resolve: { conditions: ['onesight-source', 'module', 'browser', 'import', 'default'] },
  build: { emptyOutDir: true, rolldownOptions: { input: ['index.html', 'home.html'].map(pathOf) } },
})
