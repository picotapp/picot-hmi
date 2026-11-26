/**
 * 代行モード（HMI 06 の 12.7）を、動いている既存システム風の OpenPLC（1503）と Node-RED に WebSocket でつないで確かめる。
 *
 * 使い方（picot-hmi のフォルダーで）：
 *   npx vite-node integrations/node-red/check-legacy.mts          値・警報の判定・許可リスト・書き込み・計器故障
 *   npx vite-node integrations/node-red/check-legacy.mts --trip   さらに液面を上げてトリップ → 既存 HMI でリセット（×10）
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { TankSimulator } from "../../src/sim/tankSimulator";
import type { ServerMessage } from "../../src/core/protocol";

const require = createRequire(import.meta.url);
const WebSocket = require("./node_modules/ws") as typeof import("ws");
const URL_WS = process.env.PICOT_WS ?? "ws://127.0.0.1:1880/ws/tank-legacy";
const trip = process.argv.includes("--trip");
const screenDef = JSON.parse(readFileSync(new URL("../../projects/tank/screens/02_画面定義例_タンク液面制御.json", import.meta.url), "utf8"));

const values = new Map<string, unknown>();
let status = "connecting";
let writable: string[] | undefined;
const results = new Map<number, { ok: boolean; reason?: string }>();
const ws = new WebSocket(URL_WS);
ws.on("message", (d) => {
  const m = JSON.parse(String(d)) as ServerMessage;
  if (m.t === "snapshot" || m.t === "update") for (const x of m.values) values.set(`${x.i}.${x.a}`, x.v);
  if (m.t === "snapshot") writable = m.writable;
  else if (m.t === "status") status = m.status;
  else if (m.t === "writeResult") results.set(m.id, { ok: m.ok, ...(m.ok ? {} : { reason: m.reason }) });
});
await new Promise<void>((res, rej) => {
  ws.on("open", () => res());
  ws.on("error", rej);
});
ws.send(JSON.stringify({ t: "hello", v: 1 }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, f: () => boolean, ms: number) => {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error(`待ちきれなかった：${what}`);
    await sleep(100);
  }
};
const v = (k: string) => values.get(k);
let fails = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (!ok) fails++;
  console.log(`${ok ? "OK " : "NG "} ${name}${ok ? "" : `  ${JSON.stringify(detail)}`}`);
};
let id = 0;
const write = async (instance: string, attribute: string, value: unknown, as = "operator") => {
  const my = ++id;
  ws.send(JSON.stringify({ t: "write", id: my, ref: { instance, attribute }, value, as }));
  await until(`${instance}.${attribute} の返事`, () => results.has(my), 6000);
  return results.get(my)!;
};
const demo = (act: string, value?: unknown) => ws.send(JSON.stringify({ t: "demo", act, value }));
const alarms = () => (v("$system.alarms") as { tag: string; kind: string; by?: string }[]) ?? [];
const NOT_ALLOWED = "この項目は書き込みを許可していません";

// ---- 1. つないだ直後 ----
await until("snapshot と connected", () => values.size > 0 && status === "connected", 10000);
const simKeys = [...(new TankSimulator(screenDef) as unknown as { values: Map<string, unknown> }).values.keys()];
const keys = [...values.keys()];
check(`属性の組がシミュレーターと同じ＋判定の印（${keys.length} 個）`, simKeys.every((k) => values.has(k)) && keys.filter((k) => !simKeys.includes(k)).join() === "$system.alarmJudge", {
  missing: simKeys.filter((k) => !values.has(k)), extra: keys.filter((k) => !simKeys.includes(k)),
});
check(`警報の判定：${v("$system.alarmJudge")}`, v("$system.alarmJudge") === "node-red");
check(`液面 ${v("LT-101.pv")} %・LIC ${v("LIC-101.mode")}・SP ${v("LIC-101.sp")}`, Math.abs(Number(v("LT-101.pv")) - 49.6) < 1 && v("LIC-101.mode") === "AUT");
check(`P-101 ${v("P-101.state")}・XV-101 ${v("XV-101.state")}`, v("P-101.state") === "on" && v("XV-101.state") === "on");
check(`既存の PLC に無い値は null（運転時間 ${v("P-101.runHours")}・開度 ${v("XV-101.travel")}）`, v("P-101.runHours") === null && v("XV-101.travel") === null);
check(`書ける属性：${(writable ?? []).filter((w) => !/\.(ack|opeMark)$/.test(w)).join("、")}`,
  !!writable && writable.includes("LIC-101.sp") && writable.includes("P-101.command") && !writable.includes("LIC-101.mode") && !writable.includes("XV-101.command"));

// ---- 2. 許可リストと書き込み ----
for (const [i, a, x, as] of [["LIC-101", "mode", "MAN", "operator"], ["LIC-101", "mv", 10, "operator"], ["LIC-101", "pb", 100, "engineer"], ["XV-101", "command", "off", "operator"], ["IL-101", "resetRequest", true, "operator"], ["LT-101", "limitH", 85, "engineer"]] as const) {
  const r = await write(i, a, x, as);
  check(`${i}.${a} は断る：${r.reason}`, r.reason === NOT_ALLOWED, r);
}
const r1 = await write("LIC-101", "sp", 52.5);
await until("SP の読み戻し", () => v("LIC-101.sp") === 52.5, 3000);
check(`SP 52.5 を書いて読み戻す：${JSON.stringify(r1)}`, r1.ok && JSON.stringify(v("LIC-101.changeLog")).includes('"to":52.5'));
const r2 = await write("LIC-101", "sp", 150);
check(`SP のレンジ外は先に断る：${r2.reason}`, r2.reason === "SP はレンジ（0〜100 %）内で入力してください", r2);
await write("LIC-101", "sp", 50);
check(`P-101 停止：${JSON.stringify(await write("P-101", "command", "off"))}`, true);
await until("P-101 が止まる", () => v("P-101.state") === "off", 8000);
check(`P-101 起動：${JSON.stringify(await write("P-101", "command", "on"))}`, true);
await until("P-101 が動く", () => v("P-101.state") === "on", 8000);
check("P-101 の停止・起動の状態が読み戻せる", true);
await write("P-101", "opeMark", "代行");
check("オペレーションマークは書ける（Node-RED の中だけ）", v("P-101.opeMark") === "代行");

// ---- 3. 計器故障（既存の PLC は判定しない。Node-RED が PB_AnaMon で判定する） ----
demo("fault");
await until("LT-101 が BAD", () => v("LT-101.quality") === "bad", 15000);
check(`計器故障を Node-RED が判定：${JSON.stringify(alarms().filter((a) => a.tag === "LT-101"))}`, alarms().some((a) => a.tag === "LT-101" && a.kind === "故障" && a.by === "node-red"));
check(`LIC-101 のブロック状態 ${v("LIC-101.blockStatus")}（既存の PID は AUT のまま：${v("LIC-101.mode")}）`, v("LIC-101.blockStatus") === "IOP");
demo("repair");
await until("LT-101 が戻る", () => v("LT-101.quality") === "good", 15000);
await write("LT-101", "ack", true);
await until("確認で消える", () => !alarms().some((a) => a.tag === "LT-101"), 5000);
check("確認で消える", true);

// ---- 4. トリップ → 既存 HMI でリセット ----
if (trip) {
  demo("speed", 10);
  demo("high");
  await until("LIC-101 が MAN・MV 5", () => v("LIC-101.mode") === "MAN" && v("LIC-101.mv") === 5, 5000);
  console.log("… 液面を上げています（×10）");
  await until("H・HH の警報", () => alarms().some((a) => a.tag === "LT-101" && a.kind === "HH"), 600_000);
  check(`HH を Node-RED が判定：${alarms().map((a) => `${a.tag} ${a.kind}`).join("、")}`, alarms().some((a) => a.tag === "LT-101" && a.kind === "HH" && a.by === "node-red"));
  await until("IL-101 がトリップ", () => (v("IL-101.state") as { active: boolean }).active, 600_000);
  const s = v("IL-101.state") as { causes: Record<string, boolean>; firstOut: unknown };
  check(`トリップ：原因 ${JSON.stringify(s.causes)}・ファーストアウト ${s.firstOut}（既存の PLC には無い）`, s.causes["LSHH-101"] === true && s.firstOut === null);
  await until("P-101 停止・XV-101 閉", () => v("P-101.state") === "off" && v("XV-101.state") === "off", 20_000);
  check(`インターロックの印 P-101 ${v("P-101.interlock")}・XV-101 ${v("XV-101.interlock")}`, v("P-101.interlock") === true && v("XV-101.interlock") === true);
  check(`LSHH-101 動作を Node-RED が判定`, alarms().some((a) => a.tag === "LSHH-101" && a.kind === "動作" && a.by === "node-red"));
  await until("LSHH が戻る", () => v("LSHH-101.active") === false, 600_000);
  demo("reset"); // 既存の HMI でリセット・弁を開く・AUT
  await until("トリップが解ける", () => !(v("IL-101.state") as { active: boolean }).active, 10_000);
  await write("P-101", "command", "on");
  await until("受入が戻る", () => v("P-101.state") === "on" && v("XV-101.state") === "on", 20_000);
  check("既存 HMI でリセット → P-101 を起動して受入が戻る", true);
  for (const a of alarms()) await write(a.tag, "ack", true);
  demo("speed", 1);
}

// ---- 5. 通信断 ----
demo("comm");
await until("disconnected", () => status === "disconnected", 3000);
const r4 = await write("LIC-101", "sp", 50);
check(`通信断の間は断る：${r4.reason}`, r4.reason === "通信断のため操作できません", r4);
demo("comm");
await until("connected に戻る", () => status === "connected", 5000);
await write("P-101", "opeMark", "");
check("通信が戻る", true);

ws.close();
console.log(fails ? `\n${fails} 件 NG` : "\nすべて OK");
process.exit(fails ? 1 : 0);
