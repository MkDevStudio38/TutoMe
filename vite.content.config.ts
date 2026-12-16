import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// Content script : un seul fichier IIFE, sans import (les content scripts ne sont pas des modules ES).
export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome120',
    lib: {
      entry: resolve(import.meta.dirname, 'src/content.ts'),
      formats: ['iife'],
      name: 'ScribeLibreContent',
      fileName: () => 'content.js',
    },
  },
});
