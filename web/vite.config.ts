import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 4300 },
  resolve: {
    // One copy of each: a second @microphi/di is a second injector.
    dedupe: ['@microphi/di', 'reflect-metadata', 'rxjs'],
  },
});
