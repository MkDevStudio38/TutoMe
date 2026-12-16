import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';

// Interface de l'application de bureau (Tauri) : même éditeur que l'extension.
const version = JSON.parse(readFileSync(resolve(import.meta.dirname, 'src-tauri/tauri.conf.json'), 'utf8')).version;

export default defineConfig({
  plugins: [preact()],
  define: { __DESKTOP__: 'true', 'import.meta.env.VITE_APP_VERSION': JSON.stringify(version) },
  root: resolve(import.meta.dirname, 'desktop'),
  publicDir: resolve(import.meta.dirname, 'public'),
  base: './',
  server: { port: 5174, strictPort: true },
  build: {
    outDir: resolve(import.meta.dirname, 'dist-desktop'),
    emptyOutDir: true,
    target: ['es2021', 'chrome105', 'safari15'],
  },
});
