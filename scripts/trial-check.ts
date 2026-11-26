/**
 * AI の試し（HMI 08 の 4 章）の検査。AI の出力（説明ごと）を検査にかけ、合格なら画面定義.json に保存する。
 * 使い方：npx vite-node scripts/trial-check.ts -- ai/trials/1_熱交換器 出力_1.md
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkScreen, extractJson, findingsText } from "../src/core/checkScreen";
import { parseCeCsv } from "../src/core/ce";
import settings from "../projects/tank/screens/04_設定値.json";
import type { Settings } from "../src/core/settings";

const [dir, file] = process.argv.slice(2).filter((a) => a !== "--");
const text = readFileSync(join(dir, file), "utf8");
const ceFile = join(dir, "CE表.csv");
const ce = existsSync(ceFile) ? parseCeCsv(readFileSync(ceFile, "utf8")) : undefined;
const r = checkScreen(text, settings as unknown as Settings, { ce });
console.log(findingsText(r));
if (r.ok) {
  writeFileSync(join(dir, "画面定義.json"), JSON.stringify(JSON.parse(extractJson(text)), null, 2) + "\n");
  console.log(`\n保存：${join(dir, "画面定義.json")}`);
}
process.exit(r.ok ? 0 : 1);
