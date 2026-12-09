import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { resolve } from 'node:path'

export default defineConfig({
  main: { build: { lib: { entry: resolve('src/main/index.ts') } } },
  preload: {
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          'web-dialog': resolve('src/preload/web-dialog.ts')
        }
      }
    }
  },
  renderer: { root: 'src/renderer', plugins: [react()] }
})
