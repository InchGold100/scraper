import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'
import { existsSync, renameSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

const root = fileURLToPath(new URL('.', import.meta.url))

// Vite 按输入文件相对 root 的路径输出 html（dist/src/...），
// 扩展要求 html 位于包根目录，构建后移正。
function fixHtmlPaths(): Plugin {
  return {
    name: 'fix-html-paths',
    closeBundle() {
      const srcDir = resolve(root, 'dist/src')
      if (!existsSync(srcDir)) return
      for (const page of ['popup', 'options']) {
        const from = resolve(srcDir, `${page}/index.html`)
        if (existsSync(from)) renameSync(from, resolve(root, `dist/${page}.html`))
      }
      rmSync(srcDir, { recursive: true, force: true })
    },
  }
}

// 主构建：background service worker（ES module）+ options/popup（Vue 页面）
// public/ 下的 manifest.json 会被原样复制到 dist/
export default defineConfig({
  plugins: [vue(), fixHtmlPaths()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: {
        background: resolve(root, 'src/background/index.ts'),
        options: resolve(root, 'src/options/index.html'),
        popup: resolve(root, 'src/popup/index.html'),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
      },
    },
  },
})
