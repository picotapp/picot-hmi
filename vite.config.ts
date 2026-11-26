import { defineConfig } from "vite";
import { resolve } from "node:path";

// demo/ を開発サーバーのルートにする。仕様は spec/、AI 生成の入力例は ai/
export default defineConfig({
  root: "demo",
  // 伝送器などのブロックは PICOT Blocks の JS 参照実装（リポジトリの外にあるので、開発サーバーが読めるようにする）
  server: { port: 3220, fs: { allow: [__dirname, resolve(__dirname, "vendor/picot-blocks/js")] } },
  build: { outDir: resolve(__dirname, "dist-demo"), emptyOutDir: true },
  test: { root: __dirname, include: ["test/**/*.test.ts"] },
});
