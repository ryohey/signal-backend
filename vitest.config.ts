import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["functions/src/**/*.test.ts", "test/**/*.test.ts"],
    // Every file starts with empty emulators, so they can not share them
    fileParallelism: false,
  },
})
