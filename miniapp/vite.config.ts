import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'

export default defineConfig({
  base: '/miniapp/',
  esbuild: { keepNames: true },
  plugins: [{
    name: 'pdfjs-license',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'pdfjs-LICENSE.txt', source: readFileSync(new URL('./node_modules/pdfjs-dist/LICENSE', import.meta.url), 'utf8') })
    }
  }, {
    name: 'miniapp-precompressed-assets',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const versioned: string[] = []
        for (const item of Object.values(bundle)) {
          if (!/^assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/.test(item.fileName)) continue
          const source = item.type === 'chunk' ? item.code : item.source
          const bytes = typeof source === 'string' ? Buffer.from(source) : source
          versioned.push(item.fileName)
          this.emitFile({ type: 'asset', fileName: item.fileName + '.gz', source: gzipSync(bytes, { level: 9 }) })
          this.emitFile({
            type: 'asset',
            fileName: item.fileName + '.br',
            source: brotliCompressSync(bytes, {
              params: { [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT }
            })
          })
        }
        this.emitFile({ type: 'asset', fileName: '.miniapp-versioned-assets', source: versioned.sort().join('\n') + '\n' })
      }
    }
  }],
  server: {
    port: 5173,
    host: '0.0.0.0'
  },
  preview: {
    port: 4173,
    host: '0.0.0.0'
  },
  build: {
    outDir: 'dist',
    rollupOptions: { input: ['index.html', 'web.html', 'table.html'] }
  }
})
