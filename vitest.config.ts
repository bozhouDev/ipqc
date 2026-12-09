import path from 'node:path';
import { configDefaults, defineConfig } from 'vitest/config';

const runningIntegrationTest = process.argv.some((arg) =>
  arg.includes('.integration.test.'),
);

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    exclude: runningIntegrationTest
      ? [...configDefaults.exclude]
      : [...configDefaults.exclude, '**/*.integration.test.ts'],
    env: {
      NEXT_PUBLIC_BASE_URL: 'http://localhost:3000',
    },
  },
});
