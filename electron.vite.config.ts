import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'"

// Everything is bundled, so the packaged app ships no node_modules at all. ssh2 loads these
// two native add-ons inside try/catch and falls back to node:crypto when they are missing.
const nativeAddons = [/\.node$/, 'cpu-features']

export default defineConfig({
  main: { build: { externalizeDeps: false, rollupOptions: { external: nativeAddons } } },
  preload: {
    build: {
      externalizeDeps: false,
      // Sandboxed preload scripts have to be CommonJS.
      rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } }
    }
  },
  renderer: {
    build: { minify: true },
    plugins: [
      react(),
      {
        name: 'content-security-policy',
        apply: 'build',
        transformIndexHtml: () => [
          { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP } }
        ]
      }
    ]
  }
})
