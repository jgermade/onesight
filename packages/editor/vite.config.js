import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [vue()],
  resolve: { conditions: ['onesight-source', 'module', 'browser', 'import', 'default'] },
  build: { emptyOutDir: true, rolldownOptions: { input: ['index.html', 'home.html'].map((name) => fileURLToPath(new URL(name, import.meta.url))) } },
})
