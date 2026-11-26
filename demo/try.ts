/**
 * 画面定義を 1 つ開いて、どんな画面でも動く模擬（GenericSimulator）で動かす（開発用。HMI 08・09）。
 * ?name=check/symbols-gallery.json のように、リポジトリの中の画面定義を指す
 */
import "../src/components/hmi-screen";
import { GenericSimulator } from "../src/sim/genericSimulator";
import { validateScreen } from "../src/core/validate";
import type { ScreenDef } from "../src/core/types";
import type { Settings } from "../src/core/settings";
import settingsJson from "../projects/tank/screens/04_設定値.json";

const files = import.meta.glob<ScreenDef>(["../check/*.json", "../ai/trials/*/*.json", "../projects/*/screens/*.json"], { eager: true, import: "default" });
const name = new URLSearchParams(location.search).get("name") ?? "check/symbols-gallery.json";
const def = files[`../${name}`];
const check = document.getElementById("check")!;
if (!def) check.textContent = `画面定義がありません：${name}（${Object.keys(files).map((k) => k.slice(3)).join("、")}）`;
else {
  const f = validateScreen(def, settingsJson as unknown as Settings);
  check.textContent = f.length ? `検査：${f.map((x) => `[${x.id}] ${x.message}`).join(" / ")}` : "検査：合格";
  const sim = new GenericSimulator(def, { speed: 10 });
  (window as unknown as { picotTry: GenericSimulator }).picotTry = sim;
  const el = document.querySelector("picot-hmi-screen")!;
  Object.assign(el, { definition: def, settings: settingsJson, source: sim, showPins: false });
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    sim.tick((now - last) / 1000);
    last = now;
  }, 250);
}
