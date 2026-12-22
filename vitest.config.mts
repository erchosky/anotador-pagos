import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const alias = { '@': fileURLToPath(new URL('./src', import.meta.url)) };
// The database suites exercise the storage providers directly (recovery drill,
// cleanup job); those modules are `server-only`, which only Next can resolve.
const serverAlias = { ...alias, 'server-only': fileURLToPath(new URL('./tests/helpers/server-only.ts', import.meta.url)) };

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        resolve: { alias },
        test: {
          // Component tests: a DOM, React and user events.
          name: 'dom',
          include: ['src/**/*.test.tsx'],
          environment: 'jsdom',
          // Node 25+ define su propio `localStorage` y taparía el de jsdom.
          execArgv: ['--no-experimental-webstorage'],
        },
      },
      {
        resolve: { alias: serverAlias },
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          environment: 'node',
          setupFiles: ['tests/setup/database.ts'],
          hookTimeout: 60_000,
          testTimeout: 30_000,
          fileParallelism: false,
        },
      },
      {
        resolve: { alias: serverAlias },
        test: {
          name: 'rls',
          include: ['tests/rls/**/*.test.ts'],
          environment: 'node',
          setupFiles: ['tests/setup/database.ts'],
          hookTimeout: 60_000,
          testTimeout: 30_000,
          fileParallelism: false,
        },
      },
    ],
  },
});
