import "../src/components/hmi-screen";
import { TankSimulator } from "../src/sim/tankSimulator";
import { WebSocketSource } from "../src/core/webSocketSource";
import { validateScreen } from "../src/core/validate";
import { parseCeCsv } from "../src/core/ce";
import type { ScreenDef } from "../src/core/types";
import type { Settings } from "../src/core/settings";
import screenJson from "../projects/tank/screens/02_画面定義例_タンク液面制御.json";
import settingsJson from "../projects/tank/screens/04_設定値.json";
import ceCsv from "../projects/tank/screens/例_CE表_タンク液面制御.csv?raw";
import annotations from "../spec/annotations.ja.json";

const definition = screenJson as unknown as ScreenDef;
const settings = settingsJson as unknown as Settings;

// 表示の前に画面定義を検査する（画面作成基準 §9、C&E表との突き合わせ C-10 を含む）
const findings = validateScreen(definition, settings, { ce: parseCeCsv(ceCsv), annotationIds: annotations.map((a) => a.id) });
const check = document.getElementById("check")!;
check.textContent = findings.length
  ? `画面定義の検査：${findings.length} 件の指摘　${findings.map((f) => `[${f.id}] ${f.message}`).join(" / ")}`
  : "画面定義の検査：C-1〜C-12 すべて合格（C&E表と一致）";

// ?source=ws のときは Node-RED（OpenPLC のタンクのデモ）につなぐ。既定はシミュレーター（HMI 06 の 11.1）
const params = new URLSearchParams(location.search);
const useWs = params.get("source") === "ws";
const sim = useWs ? null : new TankSimulator(definition, { speed: 10 });
// &plc=legacy は既存システム風の PLC（代行モード：HMI 06 の 12 章）
const legacy = params.get("plc") === "legacy";
const ws = useWs ? new WebSocketSource(params.get("ws") ?? `ws://127.0.0.1:1880/ws/${legacy ? "tank-legacy" : "tank"}`) : null;
const source = (sim ?? ws)!;
const el = document.querySelector("picot-hmi-screen")!;
el.definition = definition;
el.settings = settings;
el.source = source;
el.annotations = annotations;
el.showPins = true;
const pins = document.getElementById("pins") as HTMLInputElement;
pins.addEventListener("change", () => (el.showPins = pins.checked));
document.getElementById("source")!.textContent = !useWs
  ? "データ源：シミュレーター"
  : legacy
    ? "データ源：Node-RED（代行モード：警報は Node-RED が判定、書けるのは SP とポンプの指令だけ）→ 既存システム風の OpenPLC"
    : "データ源：Node-RED → OpenPLC（PICOT Blocks の ST）";
// 代行のときだけ：既存の HMI での操作（インターロックのリセット・弁を開く・AUT）の代わり
document.querySelector<HTMLButtonElement>('[data-act="reset"]')!.hidden = !(useWs && legacy);

if (sim) {
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    sim.tick((now - last) / 1000);
    last = now;
  }, 250);
}

const speed = document.getElementById("speed") as HTMLSelectElement;
if (useWs) {
  // PLC は実時間で動く。×60 は 1 スキャンの時間が長すぎるので出さない（PLC の速さは 1〜10 倍）
  speed.querySelector('option[value="60"]')?.remove();
  speed.value = "1";
}
speed.addEventListener("change", () => {
  if (sim) sim.speed = Number(speed.value);
  else ws!.demo("speed", Number(speed.value));
});
const theme = document.getElementById("theme") as HTMLSelectElement;
theme.addEventListener("change", () => (el.theme = theme.value));

document.querySelectorAll<HTMLButtonElement>("[data-act]").forEach((b) =>
  b.addEventListener("click", () => {
    const act = b.dataset.act!;
    // Node-RED のときは筋書きを Node-RED に送る（加熱・故障は PLC の模擬のビット、通信断は Node-RED の読み込みを止める）
    if (ws) return void ws.demo(act);
    if (act === "heat") sim!.setHeat(true);
    if (act === "cool") sim!.setHeat(false);
    if (act === "high") sim!.provokeHighLevel();
    if (act === "fault") sim!.setTransmitterFault(true);
    if (act === "repair") sim!.setTransmitterFault(false);
    if (act === "comm") sim!.setStatus(sim!.status === "connected" ? "disconnected" : "connected");
  }),
);

// 画面確認用（試験・スクリーンショットから操作する）
Object.assign(window, { picotSim: sim, picotSource: source });
