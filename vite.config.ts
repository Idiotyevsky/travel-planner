import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { previewBridge } from './server/preview-bridge';

export default defineConfig({
  plugins: [react(), previewBridge({ directory: process.env.SHITU_QA_DIRECTORY, offline: process.env.SHITU_QA_OFFLINE === '1' })],
  resolve: {
    alias: [
      { find: /^@earendil-works\/pi-ai$/, replacement: resolve(__dirname, 'src/core/pi-ai-browser-shim.js') },
    ],
  },
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: '127.0.0.1', watch: { ignored: ['**/.toolchain/**', '**/src-tauri/**', '**/.local/**', '**/artifacts/**'] } },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: { target: 'es2022' },
});
