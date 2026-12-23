import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Shows in the test output which runtime ran the tests.
    name: process.versions.bun ? "bun" : "node",
    include: ["src/**/*.test.ts"],
    coverage: {
      include: ["src/**"],
      exclude: ["**/*.test.ts"],
      reporter: ["text", "lcov"],
    },
  },
});
