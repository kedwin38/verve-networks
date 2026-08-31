import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@isp-os/contracts': resolve(__dirname, 'packages/contracts/src/index.ts'),
      '@isp-os/domain': resolve(__dirname, 'packages/domain/src/index.ts'),
      '@isp-os/crypto': resolve(__dirname, 'packages/crypto/src/index.ts'),
      '@isp-os/router-adapters': resolve(__dirname, 'packages/router-adapters/src/index.ts'),
    },
  },
  test: {
    include: ['packages/**/src/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15_000,
  },
});
