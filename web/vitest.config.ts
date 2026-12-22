/**
 * Test config, separate from vite.config.ts.
 *
 * vitest/config and @vitejs/plugin-react disagree about the Plugin type, so keeping the two apart
 * means the build config typechecks and the tests still get a DOM.
 */
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'happy-dom',
    include: ['src/**/*.test.tsx', 'src/**/*.test.ts'],
  },
});
