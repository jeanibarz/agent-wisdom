import { defineConfig } from 'vitest/config';

/**
 * Choose test reporters from the environment so local runs stay untouched.
 * Inside GitHub Actions (`GITHUB_ACTIONS=true`) a red leg gets inline PR
 * annotations (`github-actions`) and a machine-readable `junit.xml` that
 * `.github/workflows/ci.yml` uploads on failure. Locally only `default` runs.
 */
export function resolveReporters(
  env: NodeJS.ProcessEnv = process.env,
): ('default' | 'github-actions' | 'junit')[] {
  return env.GITHUB_ACTIONS === 'true' ? ['default', 'github-actions', 'junit'] : ['default'];
}

/**
 * The full gate (`npm test`, CI). Coverage is off unless a run passes
 * `--coverage` (`npm run test:coverage`); it is reported on demand and at
 * release (`.github/workflows/coverage.yml`) and never gates a merge.
 */
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    reporters: resolveReporters(),
    outputFile: { junit: './junit.xml' },
    coverage: {
      provider: 'v8',
      reportsDirectory: './coverage',
      reporter: ['text-summary', 'html', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
    },
  },
});
