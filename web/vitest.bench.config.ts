import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["bench/**/*.bench.ts"], globalSetup: ["test/build-server.ts"], testTimeout: 120_000, hookTimeout: 60_000, maxWorkers: 1, disableConsoleIntercept: true },
});
