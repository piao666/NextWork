import path from 'node:path';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, './src/shared'),
      '@': path.resolve(__dirname, './src/renderer'),
    },
  },
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'tests/**/*.test.ts'],
    environment: 'node',
    // I/O-heavy suites (sqlite fixtures, tar archives) can exceed the 5s
    // default on loaded CI runners; 20s keeps hung tests detectable.
    testTimeout: 20000,
    // Vitest blanks CSS by default, `?raw` imports included. The share snapshot
    // inlines the slide stylesheet verbatim, so its tests need the real text.
    css: { include: [/slidesSlide\.css/] },
  },
});
