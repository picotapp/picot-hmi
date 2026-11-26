import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ScreenDef } from "../src/core/types";
import type { Settings } from "../src/core/settings";

const spec = resolve(__dirname, "../projects/tank/screens");

export const loadScreen = (): ScreenDef =>
  JSON.parse(readFileSync(resolve(spec, "02_画面定義例_タンク液面制御.json"), "utf8"));
export const loadSettings = (): Settings => JSON.parse(readFileSync(resolve(spec, "04_設定値.json"), "utf8"));
export const loadCeCsv = (): string => readFileSync(resolve(spec, "例_CE表_タンク液面制御.csv"), "utf8");
