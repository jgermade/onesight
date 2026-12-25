import { fileURLToPath } from 'node:url'
import { jq79 } from 'jq79/vite'
import { defineConfig } from 'vite'

const pathOf = (path) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  root: pathOf('.'),
  // Each editor can be under another path.
  base: './',
  // The server does not let the page make functions from text.
  plugins: [jq79({ safeEval: true })],
  build: { emptyOutDir: true, target: 'esnext', rolldownOptions: { input: ['index.html', 'home.html', 'login.html'].map(pathOf) } },
})
