import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    setupFiles: ["./test/setup.ts"],
    environment: "jsdom",
    globalSetup: ["./test/global-setup.ts"],
    include: ["test/**/*.test.tsx"],
    testTimeout: 60_000,
    hookTimeout: 30_000,
  },
});
