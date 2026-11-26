import { defineConfig } from "vite";
import { builtinModules } from "node:module";
import { resolve } from "node:path";

// Node-RED に渡す部品（src/node：src/bridge＋記録・プロジェクトフォルダー）を 1 つの CommonJS ファイルにする（settings.js で読む）。
// better-sqlite3 は Node-RED のフォルダー（integrations/node-red/node_modules）のものを使う
export default defineConfig({
  build: {
    outDir: resolve(__dirname, "integrations/node-red/lib"),
    emptyOutDir: true,
    lib: { entry: resolve(__dirname, "src/node/index.ts"), formats: ["cjs"], fileName: () => "picot-bridge.cjs" },
    target: "node18",
    minify: false,
    rollupOptions: { external: ["better-sqlite3", ...builtinModules, ...builtinModules.map((m) => `node:${m}`)] },
  },
});
