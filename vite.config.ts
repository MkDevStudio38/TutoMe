import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { resolve } from 'node:path';

// Pages de l'extension (popup, éditeur, impression) et service worker.
// Le content script est compilé à part (vite.content.config.ts) car il doit être un fichier IIFE autonome.
export default defineConfig({
  define: { __DESKTOP__: 'false' },
  plugins: [preact()],
  base: '',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome120',
    modulePreload: false,
    rollupOptions: {
      input: {
        popup: resolve(import.meta.dirname, 'popup.html'),
        editor: resolve(import.meta.dirname, 'editor.html'),
        print: resolve(import.meta.dirname, 'print.html'),
        background: resolve(import.meta.dirname, 'src/background.ts'),
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js'),
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
