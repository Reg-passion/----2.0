import { defineConfig } from "vite";
import { resolve } from "node:path";

const projectRoot = resolve(__dirname, "../..");

export default defineConfig({
  root: __dirname,
  resolve: {
    alias: {
      "@core": resolve(projectRoot, "packages/core/src"),
      "@ui": resolve(projectRoot, "packages/ui/src"),
    },
  },
  server: {
    port: 5273,
    open: false,
  },
  build: {
    outDir: resolve(projectRoot, "dist/desktop"),
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(__dirname, "index.html"),
    },
  },
});
