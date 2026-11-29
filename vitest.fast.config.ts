import { defineConfig } from 'vitest/config';

/**
 * Fast inner-loop config: the in-process suites only. The tests that spawn the
 * built `dist/cli.js`, run `npm pack` or run the Node-18 smoke script are left
 * out, so this needs no build and finishes in about a second. It is not the
 * gate: run the full `npm test` before pushing.
 */
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/cli.test.ts', 'src/package.test.ts', 'src/smoke-node18.test.ts'],
  },
});
