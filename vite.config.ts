/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import { configDefaults } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { devBridgePlugin } from './dev/bridge';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const RECHARTS_MODULES =
  /[\\/]node_modules[\\/](?:recharts|recharts-scale|victory-vendor|d3-[^\\/]+|internmap|decimal\.js-light|lodash|react-smooth|eventemitter3|tiny-invariant|clsx|react-is)(?:[\\/]|$)/;

export default defineConfig({
  plugins: [react(), devBridgePlugin()],
  resolve: {
    alias: {
      '@': path.resolve(rootDir, 'src'),
    },
  },
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    watch: {
      // Claude Code keeps its session worktrees under .claude; they are other checkouts.
      ignored: ['**/src-tauri/**', '**/.claude/**'],
    },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: {
    target: 'chrome120',
    minify: 'esbuild',
    sourcemap: false,
    chunkSizeWarningLimit: 1400,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (RECHARTS_MODULES.test(id)) return 'recharts';
        },
      },
    },
  },
  optimizeDeps: {
    include: ['recharts'],
  },
  test: {
    pool: 'vmThreads',
    testTimeout: 15_000,
    exclude: [...configDefaults.exclude, '.claude/**', '.scratch/**'],
  },
});
