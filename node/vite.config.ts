import { resolve } from 'node:path'
import { defineConfig } from 'vite'

import dts from 'vite-plugin-dts'

const root = import.meta.dirname
const src = resolve(root, 'src')

export default defineConfig({
  resolve: {
    alias: {
      '@root': src,
      '@rule': resolve(root, '../rule'),
    },
  },
  plugins: [
    dts({
      tsconfigPath: resolve(root, 'tsconfig.json'),
      include: ['src'],
      bundleTypes: true,
      outDirs: [{ dir: resolve(root, 'dist') }],
    }),
  ],
  build: {
    target: 'esnext',
    minify: false,
    sourcemap: true,
    reportCompressedSize: false,
    lib: {
      entry: resolve(src, 'index.ts'),
      formats: ['es'],
      fileName: 'index',
    },
    rolldownOptions: {
      external: [/^@gondola-lyrics\/model(?:\/|$)/, /^node:/],
    },
  },
})
