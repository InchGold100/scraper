import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const root = fileURLToPath(new URL('.', import.meta.url))

// 内容脚本构建：content.js（隔离世界桥接）与 hook-main.js（MAIN world 注入）。
// 内容脚本必须是 IIFE，而 Vite 的 iife 构建只支持单入口，
// 因此通过 --mode hook 分两次构建（见 package.json build 脚本）。
// hook-main.ts 保持零运行时依赖自包含。
export default defineConfig(({ mode }) => {
  const isHook = mode === 'hook'
  return {
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      lib: {
        entry: resolve(root, isHook ? 'src/content/hook-main.ts' : 'src/content/index.ts'),
        name: isHook ? 'znghHookMain' : 'znghContent',
        formats: ['iife'],
        fileName: () => (isHook ? 'hook-main.js' : 'content.js'),
      },
    },
  }
})
