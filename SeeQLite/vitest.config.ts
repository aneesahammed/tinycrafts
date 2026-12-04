import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // .claude/** holds agent worktrees: full repo checkouts whose tests are not this app's.
    exclude: ['node_modules/**', 'tests/e2e/**', 'tests/performance/**', '.claude/**'],
  },
});
