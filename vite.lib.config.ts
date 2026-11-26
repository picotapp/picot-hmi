import { defineConfig } from "vite";
import { resolve } from "node:path";

// 部品ライブラリを1ファイル（ES モジュール、lit 込み）にする。PICOT サイトに同梱するため
export default defineConfig({
  build: {
    outDir: resolve(__dirname, "dist"),
    emptyOutDir: true,
    lib: { entry: resolve(__dirname, "src/index.ts"), formats: ["es"], fileName: () => "picot-hmi.js" },
    target: "es2020",
    minify: true,
  },
});
